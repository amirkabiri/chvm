"""Read only selected ZIP metadata and executable headers, never extract or launch."""
import concurrent.futures
import io
import json
import plistlib
import re
import struct
import sys
import urllib.parse
import urllib.request
import zipfile

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

class PinnedRange(io.RawIOBase):
    def __init__(self, bucket, obj):
        self.size = obj["size"]
        self.generation = obj["generation"]
        self.url = ("https://storage.googleapis.com/download/storage/v1/b/" + bucket + "/o/" +
                    urllib.parse.quote(obj["name"], safe=""))
        self.pos, self.cache = 0, {}
        self.opener = urllib.request.build_opener(NoRedirect())

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, offset, origin=0):
        if origin not in (0, 1, 2):
            raise ValueError("Invalid seek origin")
        pos = (0, self.pos, self.size)[origin] + offset
        if pos < 0:
            raise ValueError("Invalid negative ZIP offset")
        self.pos = pos
        return pos

    def readinto(self, target):
        n = max(0, min(len(target), self.size - self.pos))
        done = 0
        step = 65536
        while n > done:
            start = self.pos // step * step
            end = min(start + step, self.size) - 1
            if start not in self.cache:
                if len(self.cache) >= 16:
                    raise ValueError("Range read budget exceeded")
                url = self.url + "?" + urllib.parse.urlencode({
                    "alt": "media", "generation": self.generation,
                    "chvm-probe-range": f"{start}-{end}",
                })
                req = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}",
                                                            "Accept-Encoding": "identity"})
                with self.opener.open(req, timeout=12) as response:
                    if (response.status != 206 or
                        response.headers.get("Content-Range") != f"bytes {start}-{end}/{self.size}" or
                        response.headers.get("x-goog-generation") != self.generation or
                        response.headers.get("Content-Encoding") not in (None, "identity")):
                        raise ValueError("Range or generation receipt differed")
                    block = response.read(end - start + 2)
                    if len(block) != end - start + 1:
                        raise ValueError("Range length differed")
                self.cache[start] = block
            pos = self.pos - start
            k = min(n - done, len(self.cache[start]) - pos)
            if k <= 0:
                raise ValueError("Invalid range offset")
            target[done:done+k] = self.cache[start][pos:pos+k]
            done += k
            self.pos += k
        return done

def inspect_header(archive, milestone, cft_version=None):
    bundle = "chrome-mac-arm64/Google Chrome for Testing.app" if cft_version else "chrome-mac/Chromium.app"
    executable = "Google Chrome for Testing" if cft_version else "Chromium"
    paths = (bundle + "/Contents/Info.plist", bundle + "/Contents/MacOS/" + executable)
    with zipfile.ZipFile(archive) as z:
        matched = [i for i in z.infolist() if i.filename in paths]
        if sorted(i.filename for i in matched) != sorted(paths):
            raise ValueError("Expected unique app identity records")
        info = z.getinfo(paths[0])
        if not 0 < info.file_size <= 65536:
            raise ValueError("Unexpected plist length")
        p = plistlib.loads(z.read(info))
        version = p.get("CFBundleShortVersionString")
        if (not isinstance(version, str) or not re.fullmatch(fr"{milestone}\.[0-9]+\.[0-9]+\.[0-9]+",version)
            or p.get("CFBundleExecutable") != executable or (cft_version and version != cft_version)):
            raise ValueError("Archive version or bundle identity differed")
        with z.open(paths[1]) as binary:
            header = binary.read(8)
        if len(header) != 8 or struct.unpack("<II",header) != (0xFEEDFACF,0x0100000C):
            raise ValueError("Not a thin ARM64 executable")
        return version

def inspect(row):
    m = row["milestone"]
    if type(m) is not int or not 144 <= m <= 159:
        raise ValueError("Unexpected milestone")
    def distance(obj):
        match = re.fullmatch(r"Mac_Arm/([1-9][0-9]{6})/chrome-mac\.zip", obj["name"])
        if not match:
            raise ValueError("Invalid native object")
        return abs(int(match[1]) - row["branchPoint"]), int(match[1]) < row["branchPoint"]
    choices = [(obj,"chromium-browser-snapshots",None) for obj in sorted(row["snapshots"],key=distance)[:2]]
    cft = row["chromeForTesting"]
    if cft:
        match = re.fullmatch(fr"({m}\.[0-9]+\.[0-9]+\.[0-9]+)/mac-arm64/chrome-mac-arm64\.zip",cft["name"])
        if not match:
            raise ValueError("Invalid CfT object")
        choices.append((cft,"chrome-for-testing-public",match[1]))
    refused = []
    for obj,bucket,version in choices:
        if not 65536 <= obj["size"] <= 1024**3 or not re.fullmatch(r"[1-9][0-9]{9,19}",obj["generation"]):
            raise ValueError("Invalid archive generation or size")
        try:
            with io.BufferedReader(PinnedRange(bucket,obj)) as source:
                v = inspect_header(source,m,version)
            return {"milestone":m,"source":bucket,"object":obj,"version":v,"refused":refused,
                    "evidence":"plist-and-main-header-only"}
        except (ValueError, OSError, zipfile.BadZipFile, plistlib.InvalidFileException, TimeoutError) as err:
            refused.append({"object":obj["name"],"reason":type(err).__name__})
    return {"milestone":m,"refused":refused,"evidence":"unverified"}

if __name__ == "__main__":
    src = json.load(sys.stdin)
    if src.get("evidence") != "object-metadata-only" or [r["milestone"] for r in src["report"]] != list(range(144,160)):
        raise ValueError("Invalid metadata input")
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        result = list(pool.map(inspect, src["report"]))
    print(json.dumps({"archiveBodiesVerified":False,"browserExecuted":False,"rows":result}, indent=2))
