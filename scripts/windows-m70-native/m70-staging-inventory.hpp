#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

namespace chvm::m70_staging {

// Fixed Win_x64/587811 archive, generation 1535669834391189.
// SHA-256 fe5c6fc33db8d69c3270a22d6569fe5e9f2afb24cb0b7a0a451793c521ab6eef.
// Inventory provenance: #405 @ 5e829371, src/lib/windows-m70-runtime-tree.ts.
// This plan performs no I/O and never returns a destination supplied by input.
enum class Parent { root, mei_preload, locales, swiftshader };
struct File {
  Parent parent;
  std::string_view leaf;
  std::uint64_t bytes;
  std::string_view sha256;
};

inline constexpr std::array<File, 74> kFiles{{
    { Parent::root, "70.0.3538.0.manifest", 222, "21b950b3e13d5f692091c012192d9d014a937db52c912055c22d209a98d619fe" },
    { Parent::root, "D3DCompiler_47.dll", 4346120, "4432bbd1a390874f3f0a503d45cc48d346abc3a8c0213c289f4b615bf0ee84f3" },
    { Parent::root, "First Run", 8, "839adbaaca1c43dd4575c502ada96ebb4651f1a69b6fc5e42679beb47584181e" },
    { Parent::mei_preload, "manifest.json", 228, "ea21d2d4338e988e04cc79d66b3fb82273c5dc929928445affcf6cc4b4624e3d" },
    { Parent::mei_preload, "preloaded_data.pb", 17116, "100f9451d89fcb3273b4774418c3adcd19209f3efad4915ed8ebcd7ff6a6019f" },
    { Parent::root, "chrome.dll", 57951744, "771a3ec25fb292699ad23ff5317b720cff7dafc35abb51523acca6c6dc29dc2e" },
    { Parent::root, "chrome.exe", 1741824, "1417e4856342a6a2510a3a00a19758499a5416a20d23d2205fbc0d4b4f2a8674" },
    { Parent::root, "chrome_100_percent.pak", 1023301, "48abcb9c9c10e1ef60aae8076c7681805b93094b137c2b0a8b56bb5a2a21c11b" },
    { Parent::root, "chrome_200_percent.pak", 1342515, "8881299c084cd86debfdc4491b10e26a274f431a019e53298126983d87a64d73" },
    { Parent::root, "chrome_child.dll", 77999616, "dddf7f2c6d3c3cb9db611972adfcf39aa45adf3500651f3c7d788aa70eec10da" },
    { Parent::root, "chrome_elf.dll", 577536, "495b18aa39682e46659ec57ca6fda8c0ee0577f0aafdbcf86bc9a08d9ecf572d" },
    { Parent::root, "chrome_watcher.dll", 726528, "4671ab430395b6e6f8796a2d5d111c65ef3fe38033204d667ac7165d4d4e7706" },
    { Parent::root, "eventlog_provider.dll", 6144, "04687a010679e73d851ed165b7b1b0126fc62ee1fc28fa8e667c32f275d3cf69" },
    { Parent::root, "icudtl.dat", 10218000, "6c98bb4ccc3888ad4f94163d1654578442506f04012d5da819445a80bb85636f" },
    { Parent::root, "interactive_ui_tests.exe", 118130176, "93f9d0edd1d22e0f6b6090e20cf3ea0bf2b95a5c2750045d6af5a370be776a64" },
    { Parent::root, "libEGL.dll", 109056, "3a2666829e0c008b1f20e9575086f27a7115e71dcddc783204302a1009f32e4a" },
    { Parent::root, "libGLESv2.dll", 5013504, "c808904e5c18e96bb75b08de264df7566c62baab42974851857ae8d234cef4df" },
    { Parent::locales, "ar.pak", 306227, "08eb59da6e9adee6249efa82f4715b153117256efe0297631cdb6fceb3a65596" },
    { Parent::locales, "bg.pak", 353097, "c45addcd05079758d012676cd18dad8125fcf78d823ad39fe45e85efeba857f5" },
    { Parent::locales, "bn.pak", 451409, "0bc0edcdcfafd0668886478a5720bfc028f026c7591436d19bae1d38f193cb28" },
    { Parent::locales, "ca.pak", 220240, "6595064f9fa7cbd39f57d1ce385675f4de0b435cfc763b6d915f7c90d7ee51b8" },
    { Parent::locales, "cs.pak", 223498, "4cca593219cc498c6aa59815768693a0b2108de3ce5b6838344bd65cdb1563ac" },
    { Parent::locales, "da.pak", 200808, "2c0888c78277ca153fa39b42e31e077182391c4f6cdad93c73c690cbaaf127ea" },
    { Parent::locales, "de.pak", 218853, "7cfc3a4978d34b7e3041f33e5bb4ade71c75c8907ce9352df9f64fd59eaff375" },
    { Parent::locales, "el.pak", 386665, "bb9d1a9a75dbef17d4772aa7669364fbda0a61c3925ad4afd0003ec50621354f" },
    { Parent::locales, "en-GB.pak", 180638, "92f614266412df1bf5425f6979a7de2f5bb0fa5c0fcb290ef601a8a4619a94c6" },
    { Parent::locales, "en-US.pak", 182364, "3f9fbd3929ded3d9bcf75eafcd37e3a73723ec307966c500e50408a781dc4423" },
    { Parent::locales, "es-419.pak", 216651, "5ddfe6a738b23eb442597cd1acde6b0521c4aa3958515c856576aafe19e914e4" },
    { Parent::locales, "es.pak", 220157, "671ebf81688318ae72f0ec1351fad96962f665e3d1fffcb7d3fa4c0afe904eb8" },
    { Parent::locales, "et.pak", 196323, "3b0feed039c388405e05180385e1915f7299f03de9622a487701c245abbab01e" },
    { Parent::locales, "fi.pak", 202945, "13e3acc221d39a6e8effabfc7c64315320162abce4eaeea73765954010c513f6" },
    { Parent::locales, "fil.pak", 223211, "cfdea3da0bec54dd0cd72ee812043ac4321232d8479373699634a80cce79f989" },
    { Parent::locales, "fr.pak", 234702, "8716e481673a9a3e4eb645ad60122869308953d0d5c7d59762c391d9c9dc2853" },
    { Parent::locales, "gu.pak", 429098, "cfdea27c6c136800488fa752485492510d0fb76f3ba08c79b2c9415e855ccfbf" },
    { Parent::locales, "he.pak", 261312, "dba8d0dcf05531d7e6236748c60809a901e1207725c2204dd005eacbf481d0fc" },
    { Parent::locales, "hi.pak", 444879, "d55b761ab99043e7f90276ba46467574439c8272bb1365795f9d8f4227c7073f" },
    { Parent::locales, "hr.pak", 211686, "34947051bde2587878a934c4f9a26641482350b655e164aaee6103e730712abe" },
    { Parent::locales, "hu.pak", 231452, "54a00356bb25420d0cac3dd0349e12b962a438277f4edfc3f9c72ebe5e0bffaf" },
    { Parent::locales, "id.pak", 194134, "c539aea44438e184547a9db37c1bf4bf66269cd4b3edad644de602918bc1cde0" },
    { Parent::locales, "it.pak", 212983, "cb104c72fc1ec246a31cf9c7d23583f2b8695ba12cf30369cc15738fca42b361" },
    { Parent::locales, "ja.pak", 263220, "0fa046a646948998c15da10350e4ce3f6c6142931a198be223e0483446a2b2e1" },
    { Parent::locales, "kn.pak", 504452, "fe6a970b6ea5871b477ad13f126023240f0a6685e53dfb078e157293cb766c42" },
    { Parent::locales, "ko.pak", 220873, "884787b3c524c1fd1c0ca6e5c4cf69283b31a919102b6d39a3dc451ed7b99f6b" },
    { Parent::locales, "lt.pak", 227237, "e902b9e0fcd44b1b73b14c928c97844b3e75cb3cf08d6b3d742113c7fe3b1951" },
    { Parent::locales, "lv.pak", 226397, "29017fc95ddec3ec707211362df8ce8c49d18254977edc95f88803ba16f3fc46" },
    { Parent::locales, "ml.pak", 544736, "83c72642b395ef9430f833a9cae37b2e20b1f5752dac1529fcce876f8f1afc7e" },
    { Parent::locales, "mr.pak", 437229, "dee8d9d19392240096951abcad5e9254caeb6410b2b5ea659e2f8628577e8574" },
    { Parent::locales, "ms.pak", 201089, "12bd4efb6a1e7927fffa12c0594707c2a99bb822bd39167ab5951501f2346a8e" },
    { Parent::locales, "nb.pak", 198068, "79fa426b4b04b58ee6b969e21233dff4a145996d622866b6875885c7f4adffb8" },
    { Parent::locales, "nl.pak", 207307, "4de758d2c3df42c9183a0cd33a7329efce693177891669c5f48896934dbe1a7a" },
    { Parent::locales, "pl.pak", 219185, "4e749754adbd9b1e0525000662c6029bbc497188abef787e5fc0a4a044902208" },
    { Parent::locales, "pt-BR.pak", 213410, "aeda7ab47e7d6820b10030f4dcf3ea8d1e2d3b8e6edeea1d236b47d8d59a56dd" },
    { Parent::locales, "pt-PT.pak", 215583, "8ed01f17fcb1d37b8fbd91e2c22e689e0d833f7c64b8932adbf27bc6118a819f" },
    { Parent::locales, "ro.pak", 221521, "ddffa46dd098cfcd9e3cc466d4c885da137c61a65ef0dce6dd265e1f0bd389b0" },
    { Parent::locales, "ru.pak", 338304, "d216298be73eab8126dad32085aefcc27606d303db66cdb5bb76df1528517206" },
    { Parent::locales, "sk.pak", 227394, "bc970ce0dbeb2bf6a7b18f343c7c6d568c49c73bf01b4cdcd10f946dfcaee5f6" },
    { Parent::locales, "sl.pak", 212524, "bb480e7863f0efd76c4d68bb5d83f732acd57aeca764e81e64bfa387de2afceb" },
    { Parent::locales, "sr.pak", 331064, "8b8e1641430d35c62cd9df52fb9fc61c5d971e3153a96e8205dea777d0f651c2" },
    { Parent::locales, "sv.pak", 199241, "dbae1fa48783639dd8f5ce311a3311b2d0a4268d345f69759e9bab09cc4aca42" },
    { Parent::locales, "ta.pak", 513304, "ce5546571a7f189dd4484d48648ebb2e77030c25635d7dcc4d257d5c647f45ae" },
    { Parent::locales, "te.pak", 485482, "003d4e139bd2aa6b8e7ef5ad63ae7890e8472b200f459377fa4e7a4b812a9cfd" },
    { Parent::locales, "th.pak", 412942, "aab0d9b12524d11d0f381d4a3a9e3ae823323cbd163fc880d4e51b64f7f72ff5" },
    { Parent::locales, "tr.pak", 213284, "9bfd2ed4a70351e4b36089585fcca6457aef805c17fadad676ea4c2696885d78" },
    { Parent::locales, "uk.pak", 345287, "9b0bc29f2a6a36c8d2257c0ccfd1265cb75c09dc60e522b583fcba1c0be8d14e" },
    { Parent::locales, "vi.pak", 245710, "51e212491ac9448d37f09dab03518bda948d78dfc171cd007a23660996752953" },
    { Parent::locales, "zh-CN.pak", 184414, "13e1a028fd8c495d51ea63ad7b8bcc5ef825d3afd9aaaed6558f851e4e9d2295" },
    { Parent::locales, "zh-TW.pak", 184480, "0b1b9d39b05f75afada8d41d23ad331a3c2e96c0da1efbc49ebdde7da3a89d23" },
    { Parent::root, "nacl_irt_x86_64.nexe", 3868208, "e49fb80ddbe36be8f3473d0e1083a0c7054be06e7ab634ec15635d5c35bd2449" },
    { Parent::root, "natives_blob.bin", 113424, "d37fc2efab0828a41b8226faa3f81d92dfd9b32abb849d1dafad676b5c29e4cd" },
    { Parent::root, "notification_helper.exe", 571392, "14b47864db48f1ce19cbcbbadacadf9a2b53573a31b32b778d0b3468a2b245c3" },
    { Parent::root, "resources.pak", 13298146, "d4aab13278417950072aa320bef89f90337d05ba914898fd21010e19558dee59" },
    { Parent::swiftshader, "libEGL.dll", 144384, "aaaab37fc2f7ab51abd2a593444c21ba10dc4eb32c0b855d44622454e31f3663" },
    { Parent::swiftshader, "libGLESv2.dll", 2662400, "d919771cd6a40e82f08da5279e966907d3518d3120d736ac36b7c4f7efb833dc" },
    { Parent::root, "v8_context_snapshot.bin", 1037944, "5ab3d4874bf75db0b892393e90e5557cc2033424e50638d84d95a6b0de1aac3a" },
}};

constexpr std::string_view directory_name(Parent parent) {
  switch (parent) {
    case Parent::root: return {};
    case Parent::mei_preload: return "MEIPreload";
    case Parent::locales: return "locales";
    case Parent::swiftshader: return "swiftshader";
  }
  return {};
}

constexpr bool matches(std::string_view name, const File& expected) {
  if (expected.parent == Parent::root) return name == expected.leaf;
  const auto dir = directory_name(expected.parent);
  return name.size() == dir.size() + 1 + expected.leaf.size()
      && name.starts_with(dir) && name[dir.size()] == '/'
      && name.substr(dir.size() + 1) == expected.leaf;
}

// Instantiate per transaction after admitting its held staging directory.
// The caller must map these fixed parent IDs to admitted held handles and
// derive byte counts and SHA-256 from the actual written file, never from a
// caller-supplied stream header or receipt. "Complete" is only file coverage;
// the writer must separately verify exact held directory membership and
// identities before writing or promoting any receipt.
class Inventory {
 public:
  constexpr std::optional<std::size_t> reserve(std::string_view name,
                                               std::uint64_t declared_bytes) {
    if (failed_) return std::nullopt;
    for (std::size_t slot = 0; slot < kFiles.size(); ++slot) {
      const auto& expected = kFiles[slot];
      if (!matches(name, expected)) continue;
      if (reserved_[slot] || declared_bytes != expected.bytes) break;
      reserved_[slot] = true;
      return slot;
    }
    failed_ = true;
    return std::nullopt;
  }

  constexpr bool verify_written(std::size_t slot, std::uint64_t actual_bytes,
                                std::string_view actual_sha256) {
    if (failed_ || slot >= kFiles.size() || !reserved_[slot] || verified_[slot] ||
        actual_bytes != kFiles[slot].bytes || actual_sha256 != kFiles[slot].sha256) {
      failed_ = true;
      return false;
    }
    verified_[slot] = true;
    ++verified_count_;
    return true;
  }

  constexpr bool complete() const { return !failed_ && verified_count_ == kFiles.size(); }

 private:
  std::array<bool, kFiles.size()> reserved_{};
  std::array<bool, kFiles.size()> verified_{};
  std::size_t verified_count_ = 0;
  bool failed_ = false;
};
}  // namespace chvm::m70_staging
