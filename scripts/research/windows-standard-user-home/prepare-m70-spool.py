"""Private fixture transport for one reviewed Chromium 70 ZIP, never an extractor.

The only output contains a fixed magic plus raw member bytes in the same
compiled ordinal order as the native-held inventory. It carries no paths,
counts to allocate, executable instructions, or destination. Keep this
unprivileged byte producer separate from the native file writer.
"""
from __future__ import annotations

import argparse
import hashlib
import stat
import sys
import zipfile
from typing import BinaryIO

ARCHIVE_BYTES = 136_728_839
ARCHIVE_SHA256 = "fe5c6fc33db8d69c3270a22d6569fe5e9f2afb24cb0b7a0a451793c521ab6eef"
MAGIC = b"CHVM70S1"
ROOT = "chrome-win32/"
DIRECTORIES = {ROOT, ROOT + "MEIPreload/", ROOT + "locales/", ROOT + "swiftshader/"}
CHUNK = 65_536
# Exact Win_x64/587811, generation 1535669834391189, from #405 at 5e829371.
# Keep in the same order as m70-staging-inventory.hpp, which verifies again.
FILES = (
    ("70.0.3538.0.manifest", 222, "21b950b3e13d5f692091c012192d9d014a937db52c912055c22d209a98d619fe"),
    ("D3DCompiler_47.dll", 4346120, "4432bbd1a390874f3f0a503d45cc48d346abc3a8c0213c289f4b615bf0ee84f3"),
    ("First Run", 8, "839adbaaca1c43dd4575c502ada96ebb4651f1a69b6fc5e42679beb47584181e"),
    ("MEIPreload/manifest.json", 228, "ea21d2d4338e988e04cc79d66b3fb82273c5dc929928445affcf6cc4b4624e3d"),
    ("MEIPreload/preloaded_data.pb", 17116, "100f9451d89fcb3273b4774418c3adcd19209f3efad4915ed8ebcd7ff6a6019f"),
    ("chrome.dll", 57951744, "771a3ec25fb292699ad23ff5317b720cff7dafc35abb51523acca6c6dc29dc2e"),
    ("chrome.exe", 1741824, "1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674"),
    ("chrome_100_percent.pak", 1023301, "48abcb9c9c10e1ef60aae8076c7681805b93094b137c2b0a8b56bb5a2a21c11b"),
    ("chrome_200_percent.pak", 1342515, "8881299c084cd86debfdc4491b10e26a274f431a019e53298126983d87a64d73"),
    ("chrome_child.dll", 77999616, "dddf7f2c6d3c3cb9db611972adfcf39aa45adf3500651f3c7d788aa70eec10da"),
    ("chrome_elf.dll", 577536, "495b18aa39682e46659ec57ca6fda8c0ee0577f0aafdbcf86bc9a08d9ecf572d"),
    ("chrome_watcher.dll", 726528, "4671ab430395b6e6f8796a2d5d111c65ef3fe38033204d667ac7165d4d4e7706"),
    ("eventlog_provider.dll", 6144, "04687a010679e73d851ed165b7b1b0126fc62ee1fc28fa8e667c32f275d3cf69"),
    ("icudtl.dat", 10218000, "6c98bb4ccc3888ad4f94163d1654578442506f04012d5da819445a80bb85636f"),
    ("interactive_ui_tests.exe", 118130176, "93f9d0edd1d22e0f6b6090e20cf3ea0bf2b95a5c2750045d6af5a370be776a64"),
    ("libEGL.dll", 109056, "3a2666829e0c008b1f20e9575086f27a7115e71dcddc783204302a1009f32e4a"),
    ("libGLESv2.dll", 5013504, "c808904e5c18e96bb75b08de264df7566c62baab42974851857ae8d234cef4df"),
    ("locales/ar.pak", 306227, "08eb59da6e9adee6249efa82f4715b153117256efe0297631cdb6fceb3a65596"),
    ("locales/bg.pak", 353097, "c45addcd05079758d012676cd18dad8125fcf78d823ad39fe45e85efeba857f5"),
    ("locales/bn.pak", 451409, "0bc0edcdcfafd0668886478a5720bfc028f026c7591436d19bae1d38f193cb28"),
    ("locales/ca.pak", 220240, "6595064f9fa7cbd39f57d1ce385675f4de0b435cfc763b6d915f7c90d7ee51b8"),
    ("locales/cs.pak", 223498, "4cca593219cc498c6aa59815768693a0b2108de3ce5b6838344bd65cdb1563ac"),
    ("locales/da.pak", 200808, "2c0888c78277ca153fa39b42e31e077182391c4f6cdad93c73c690cbaaf127ea"),
    ("locales/de.pak", 218853, "7cfc3a4978d34b7e3041f33e5bb4ade71c75c8907ce9352df9f64fd59eaff375"),
    ("locales/el.pak", 386665, "bb9d1a9a75dbef17d4772aa7669364fbda0a61c3925ad4afd0003ec50621354f"),
    ("locales/en-GB.pak", 180638, "92f614266412df1bf5425f6979a7de2f5bb0fa5c0fcb290ef601a8a4619a94c6"),
    ("locales/en-US.pak", 182364, "3f9fbd3929ded3d9bcf75eafcd37e3a73723ec307966c500e50408a781dc4423"),
    ("locales/es-419.pak", 216651, "5ddfe6a738b23eb442597cd1acde6b0521c4aa3958515c856576aafe19e914e4"),
    ("locales/es.pak", 220157, "671ebf81688318ae72f0ec1351fad96962f665e3d1fffcb7d3fa4c0afe904eb8"),
    ("locales/et.pak", 196323, "3b0feed039c388405e05180385e1915f7299f03de9622a487701c245abbab01e"),
    ("locales/fi.pak", 202945, "13e3acc221d39a6e8effabfc7c64315320162abce4eaeea73765954010c513f6"),
    ("locales/fil.pak", 223211, "cfdea3da0bec54dd0cd72ee812043ac4321232d8479373699634a80cce79f989"),
    ("locales/fr.pak", 234702, "8716e481673a9a3e4eb645ad60122869308953d0d5c7d59762c391d9c9dc2853"),
    ("locales/gu.pak", 429098, "cfdea27c6c136800488fa752485492510d0fb76f3ba08c79b2c9415e855ccfbf"),
    ("locales/he.pak", 261312, "dba8d0dcf05531d7e6236748c60809a901e1207725c2204dd005eacbf481d0fc"),
    ("locales/hi.pak", 444879, "d55b761ab99043e7f90276ba46467574439c8272bb1365795f9d8f4227c7073f"),
    ("locales/hr.pak", 211686, "34947051bde2587878a934c4f9a26641482350b655e164aaee6103e730712abe"),
    ("locales/hu.pak", 231452, "54a00356bb25420d0cac3dd0349e12b962a438277f4edfc3f9c72ebe5e0bffaf"),
    ("locales/id.pak", 194134, "c539aea44438e184547a9db37c1bf4bf66269cd4b3edad644de602918bc1cde0"),
    ("locales/it.pak", 212983, "cb104c72fc1ec246a31cf9c7d23583f2b8695ba12cf30369cc15738fca42b361"),
    ("locales/ja.pak", 263220, "0fa046a646948998c15da10350e4ce3f6c6142931a198be223e0483446a2b2e1"),
    ("locales/kn.pak", 504452, "fe6a970b6ea5871b477ad13f126023240f0a6685e53dfb078e157293cb766c42"),
    ("locales/ko.pak", 220873, "884787b3c524c1fd1c0ca6e5c4cf69283b31a919102b6d39a3dc451ed7b99f6b"),
    ("locales/lt.pak", 227237, "e902b9e0fcd44b1b73b14c928c97844b3e75cb3cf08d6b3d742113c7fe3b1951"),
    ("locales/lv.pak", 226397, "29017fc95ddec3ec707211362df8ce8c49d18254977edc95f88803ba16f3fc46"),
    ("locales/ml.pak", 544736, "83c72642b395ef9430f833a9cae37b2e20b1f5752dac1529fcce876f8f1afc7e"),
    ("locales/mr.pak", 437229, "dee8d9d19392240096951abcad5e9254caeb6410b2b5ea659e2f8628577e8574"),
    ("locales/ms.pak", 201089, "12bd4efb6a1e7927fffa12c0594707c2a99bb822bd39167ab5951501f2346a8e"),
    ("locales/nb.pak", 198068, "79fa426b4b04b58ee6b969e21233dff4a145996d622866b6875885c7f4adffb8"),
    ("locales/nl.pak", 207307, "4de758d2c3df42c9183a0cd33a7329efce693177891669c5f48896934dbe1a7a"),
    ("locales/pl.pak", 219185, "4e749754adbd9b1e0525000662c6029bbc497188abef787e5fc0a4a044902208"),
    ("locales/pt-BR.pak", 213410, "aeda7ab47e7d6820b10030f4dcf3ea8d1e2d3b8e6edeea1d236b47d8d59a56dd"),
    ("locales/pt-PT.pak", 215583, "8ed01f17fcb1d37b8fbd91e2c22e689e0d833f7c64b8932adbf27bc6118a819f"),
    ("locales/ro.pak", 221521, "ddffa46dd098cfcd9e3cc466d4c885da137c61a65ef0dce6dd265e1f0bd389b0"),
    ("locales/ru.pak", 338304, "d216298be73eab8126dad32085aefcc27606d303db66cdb5bb76df1528517206"),
    ("locales/sk.pak", 227394, "bc970ce0dbeb2bf6a7b18f343c7c6d568c49c73bf01b4cdcd10f946dfcaee5f6"),
    ("locales/sl.pak", 212524, "bb480e7863f0efd76c4d68bb5d83f732acd57aeca764e81e64bfa387de2afceb"),
    ("locales/sr.pak", 331064, "8b8e1641430d35c62cd9df52fb9fc61c5d971e3153a96e8205dea777d0f651c2"),
    ("locales/sv.pak", 199241, "dbae1fa48783639dd8f5ce311a3311b2d0a4268d345f69759e9bab09cc4aca42"),
    ("locales/ta.pak", 513304, "ce5546571a7f189dd4484d48648ebb2e77030c25635d7dcc4d257d5c647f45ae"),
    ("locales/te.pak", 485482, "003d4e139bd2aa6b8e7ef5ad63ae7890e8472b200f459377fa4e7a4b812a9cfd"),
    ("locales/th.pak", 412942, "aab0d9b12524d11d0f381d4a3a9e3ae823323cbd163fc880d4e51b64f7f72ff5"),
    ("locales/tr.pak", 213284, "9bfd2ed4a70351e4b36089585fcca6457aef805c17fadad676ea4c2696885d78"),
    ("locales/uk.pak", 345287, "9b0bc29f2a6a36c8d2257c0ccfd1265cb75c09dc60e522b583fcba1c0be8d14e"),
    ("locales/vi.pak", 245710, "51e212491ac9448d37f09dab03518bda948d78dfc171cd007a23660996752953"),
    ("locales/zh-CN.pak", 184414, "13e1a028fd8c495d51ea63ad7b8bcc5ef825d3afd9aaaed6558f851e4e9d2295"),
    ("locales/zh-TW.pak", 184480, "0b1b9d39b05f75afada8d41d23ad331a3c2e96c0da1efbc49ebdde7da3a89d23"),
    ("nacl_irt_x86_64.nexe", 3868208, "e49fb80ddbe36be8f3473d0e1083a0c7054be06e7ab634ec15635d5c35bd2449"),
    ("natives_blob.bin", 113424, "d37fc2efab0828a41b8226faa3f81d92dfd9b32abb849d1dafad676b5c29e4cd"),
    ("notification_helper.exe", 571392, "14b47864db48f1ce19cbcbbadacadf9a2b53573a31b32b778d0b3468a2b245c3"),
    ("resources.pak", 13298146, "d4aab13278417950072aa320bef89f90337d05ba914898fd21010e19558dee59"),
    ("swiftshader/libEGL.dll", 144384, "aaaab37fc2f7ab51abd2a593444c21ba10dc4eb32c0b855d44622454e31f3663"),
    ("swiftshader/libGLESv2.dll", 2662400, "d919771cd6a40e82f08da5279e966907d3518d3120d736ac36b7c4f7efb833dc"),
    ("v8_context_snapshot.bin", 1037944, "5ab3d4874bf75db0b892393e90e5557cc2033424e50638d84d95a6b0de1aac3a"),
)


def authenticate(archive: BinaryIO) -> None:
    archive.seek(0)
    digest = hashlib.sha256()
    length = 0
    while length < ARCHIVE_BYTES:
        block = archive.read(min(CHUNK, ARCHIVE_BYTES - length))
        if not block:
            raise ValueError("reviewed archive is truncated")
        length += len(block)
        digest.update(block)
    if archive.read(1) or digest.hexdigest() != ARCHIVE_SHA256:
        raise ValueError("reviewed archive length or SHA-256 differs")
    archive.seek(0)


def emit_members(archive: BinaryIO, sink: BinaryIO,
                 expected: tuple[tuple[str, int, str], ...] = FILES) -> None:
    with zipfile.ZipFile(archive) as source:
        infos = source.infolist()
        if len(infos) > len(expected) + len(DIRECTORIES):
            raise ValueError("too many reviewed ZIP members")
        reviewed = {ROOT + name: size for name, size, _ in expected}
        inventory: dict[str, zipfile.ZipInfo] = {}
        observed = set()
        for info in infos:
            name = info.filename
            if name != info.orig_filename or name in observed or info.flag_bits & 1:
                raise ValueError("ambiguous or encrypted ZIP entry")
            observed.add(name)
            mode = stat.S_IFMT(info.external_attr >> 16) if info.create_system == 3 else 0
            if info.is_dir():
                if name not in DIRECTORIES or info.file_size or mode not in (0, stat.S_IFDIR):
                    raise ValueError("unreviewed ZIP directory")
                continue
            if (mode not in (0, stat.S_IFREG) or name not in reviewed
                    or info.file_size != reviewed[name]
                    or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise ValueError("archive member disagrees with reviewed inventory")
            inventory[name] = info
        if inventory.keys() != reviewed.keys():
            raise ValueError("incomplete reviewed ZIP inventory")

        sink.write(MAGIC)
        # None of the ZIP names are used in the filesystem. A failed producer
        # must never be handed to the consumer; the native gate also verifies
        # per-slot bytes and end-of-stream before receipt admission.
        for relative, length, sha256 in expected:
            remaining = length
            digest = hashlib.sha256()
            with source.open(inventory[ROOT + relative]) as member:
                while remaining:
                    block = member.read(min(CHUNK, remaining))
                    if not block:
                        raise ValueError("reviewed member is truncated")
                    remaining -= len(block)
                    digest.update(block)
                    sink.write(block)
                if member.read(1) or digest.hexdigest() != sha256:
                    raise ValueError("reviewed member length or SHA-256 differs")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", help="private staged copy of the reviewed ZIP")
    args = parser.parse_args()
    with open(args.archive, "rb") as archive:
        authenticate(archive)
        emit_members(archive, sys.stdout.buffer)
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
