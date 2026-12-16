## [1.21.4](https://github.com/amirkabiri/chvm/compare/v1.21.3...v1.21.4) (2026-12-16)

### 🐛 Bug Fixes

* **ls:** distinguish catalog channels from browser editions ([#575](https://github.com/amirkabiri/chvm/issues/575)) ([0070deb](https://github.com/amirkabiri/chvm/commit/0070deb492380fc4a48e5c4e17adf92f1ed98507))

### 📚 Documentation

* clarify when documentation ships to npm ([#586](https://github.com/amirkabiri/chvm/issues/586)) ([21cbb6f](https://github.com/amirkabiri/chvm/commit/21cbb6f1ddc69e4097f2202673c2829ab86737e6))

## [1.21.3](https://github.com/amirkabiri/chvm/compare/v1.21.2...v1.21.3) (2026-12-16)

### 🐛 Bug Fixes

* **update:** explain when a Chromium catalog is empty ([#585](https://github.com/amirkabiri/chvm/issues/585)) ([580d9b0](https://github.com/amirkabiri/chvm/commit/580d9b064eb6bbede7aba9abfcfdf9861ad65876))

### 📚 Documentation

* isolate the Mac quickstart and show verified Linux coverage ([#570](https://github.com/amirkabiri/chvm/issues/570)) ([32acfc7](https://github.com/amirkabiri/chvm/commit/32acfc7d1ddf98c7aabbb1e72636f78b3b1fb2ad))
* use a separate temporary home for Mac preview tests ([d3231a8](https://github.com/amirkabiri/chvm/commit/d3231a8d4820f968f9d43a1c5236034430436b33))

## [1.21.2](https://github.com/amirkabiri/chvm/compare/v1.21.1...v1.21.2) (2026-12-15)

### 🐛 Bug Fixes

* **ls:** avoid creating storage when listing versions ([cb37c0d](https://github.com/amirkabiri/chvm/commit/cb37c0d294d786060e90e64fbbf749edff93c708))

## [1.21.1](https://github.com/amirkabiri/chvm/compare/v1.21.0...v1.21.1) (2026-12-15)

### 📚 Documentation

* label the exact Chromium build in the terminal video ([8bcec5a](https://github.com/amirkabiri/chvm/commit/8bcec5a9d4bc0a311427e8cb8525550eeafdbcd6))
* record the Windows GUI proof for chvm 1.16.1 ([3edadad](https://github.com/amirkabiri/chvm/commit/3edadad1b98d43ffbdb9b340db85e9b15207744f))
* show a real chvm terminal and Chromium launch video ([e38f3ff](https://github.com/amirkabiri/chvm/commit/e38f3ff07016507afcb29d65b3bd650cc64db669))

### ♻️ Code Refactoring

* preserve selected storage through snapshot auto-install ([fbd4479](https://github.com/amirkabiri/chvm/commit/fbd4479153df92f7ae18bbccb0140067a3f5f738))

## [1.21.0](https://github.com/amirkabiri/chvm/compare/v1.20.5...v1.21.0) (2026-12-15)

### ✨ Features

* **linux:** add an opt-in Chromium 93 preview on Ubuntu ([#541](https://github.com/amirkabiri/chvm/issues/541)) ([f7f424a](https://github.com/amirkabiri/chvm/commit/f7f424a81008ebcdf99cd00e2169e783901e011f))

### 📚 Documentation

* define the Firefox cleanup release gate ([#522](https://github.com/amirkabiri/chvm/issues/522)) ([7b487fa](https://github.com/amirkabiri/chvm/commit/7b487fae9a93d13306ef4e208f20061ed8039b8e))
* define the unresolved Firefox launch guard ([#527](https://github.com/amirkabiri/chvm/issues/527)) ([2bdbb2c](https://github.com/amirkabiri/chvm/commit/2bdbb2ce74701a2883e73fbe2f7be2d1e02f1daf))
* lead the desktop quickstart with Chromium 70 ([#519](https://github.com/amirkabiri/chvm/issues/519)) ([e86d4dd](https://github.com/amirkabiri/chvm/commit/e86d4dd9a002a5666e54f7ec30fafa492fc1b779))
* make the 15-second README demo click-to-play ([#513](https://github.com/amirkabiri/chvm/issues/513)) ([4432d61](https://github.com/amirkabiri/chvm/commit/4432d615b8341f86ff4f272aa0f041ac492e15cf))
* record Chromium 70 evidence on Apple Silicon ([#526](https://github.com/amirkabiri/chvm/issues/526)) ([9330d6a](https://github.com/amirkabiri/chvm/commit/9330d6a0039889147bdd669a1832622b86dbebba))
* record the exact Linux Firefox uninstall inventory ([#508](https://github.com/amirkabiri/chvm/issues/508)) ([33c5234](https://github.com/amirkabiri/chvm/commit/33c5234e77292e085f8ed4fb12589596b7b4839b)), references [#484](https://github.com/amirkabiri/chvm/issues/484)
* show exact Chromium launches with a 15-second demo ([#510](https://github.com/amirkabiri/chvm/issues/510)) ([7fa2b48](https://github.com/amirkabiri/chvm/commit/7fa2b48c12e5f0a92443ac3e13fc76abdd4eb353))

### ✅ Tests

* bind staged Firefox receipts to the reviewed inventory ([#517](https://github.com/amirkabiri/chvm/issues/517)) ([e8bbfdd](https://github.com/amirkabiri/chvm/commit/e8bbfddcd125257908b557252945c33933b0240b)), references [#484](https://github.com/amirkabiri/chvm/issues/484)
* qualify the exact installed Linux Firefox tree ([#520](https://github.com/amirkabiri/chvm/issues/520)) ([788197d](https://github.com/amirkabiri/chvm/commit/788197ded70a49a38da06d0d60ce2b0745b6d547)), references [#484](https://github.com/amirkabiri/chvm/issues/484)
* verify one exact staged Firefox removal boundary ([#518](https://github.com/amirkabiri/chvm/issues/518)) ([fc5d69d](https://github.com/amirkabiri/chvm/commit/fc5d69d767336175a0638a5126742b8c8ed70ddb)), references [#484](https://github.com/amirkabiri/chvm/issues/484)
* verify staged Firefox inventory under the provider lock ([#515](https://github.com/amirkabiri/chvm/issues/515)) ([5fd4519](https://github.com/amirkabiri/chvm/commit/5fd45196528a955695452038d1694d5f2b3755ac)), references [#484](https://github.com/amirkabiri/chvm/issues/484)

### 👷 CI/CD

* run full macOS CLI and sealed package checks on one runner ([8a6a4f2](https://github.com/amirkabiri/chvm/commit/8a6a4f2203a3be063094064241d912e039663e5d))
* use stock macOS 15 ARM for the sealed package check ([#547](https://github.com/amirkabiri/chvm/issues/547)) ([ed05f5b](https://github.com/amirkabiri/chvm/commit/ed05f5b9fb79da05b4960a648bdb887b01ce9c43))

## [1.20.5](https://github.com/amirkabiri/chvm/compare/v1.20.4...v1.20.5) (2026-12-14)

### 🐛 Bug Fixes

* explain pnpm release-age retry timing ([#507](https://github.com/amirkabiri/chvm/issues/507)) ([aee4643](https://github.com/amirkabiri/chvm/commit/aee464393090caeed6f25cd8d273e2c6d6aedbc8))

### 📚 Documentation

* define the first managed Linux Firefox uninstall slice ([#505](https://github.com/amirkabiri/chvm/issues/505)) ([4a6285a](https://github.com/amirkabiri/chvm/commit/4a6285aa5513e770970d3e14382349451a579a0e))

## [1.20.4](https://github.com/amirkabiri/chvm/compare/v1.20.3...v1.20.4) (2026-12-14)

### 🐛 Bug Fixes

* skip upgrade notices for temporary package-runner copies ([#504](https://github.com/amirkabiri/chvm/issues/504)) ([404fadf](https://github.com/amirkabiri/chvm/commit/404fadff602957db1121a43f33462cf215dfe9ca))

### 📚 Documentation

* label the desktop ZIP's pinned chvm version ([#500](https://github.com/amirkabiri/chvm/issues/500)) ([fb74f74](https://github.com/amirkabiri/chvm/commit/fb74f74bfd5a22b30529359f1e50e452523a352f))

### ✅ Tests

* keep Firefox removal preflight behind the provider lock ([#503](https://github.com/amirkabiri/chvm/issues/503)) ([04d1fc3](https://github.com/amirkabiri/chvm/commit/04d1fc325e969add44037f4e7d9c922a6ea6fb88))
* refuse hard-linked Firefox cleanup intents ([#501](https://github.com/amirkabiri/chvm/issues/501)) ([3d1bda9](https://github.com/amirkabiri/chvm/commit/3d1bda9ef8fea6ad3d6724cf412df8056f997ac5))
* reject extra inner tar members in sealed PR betas ([#499](https://github.com/amirkabiri/chvm/issues/499)) ([01f5825](https://github.com/amirkabiri/chvm/commit/01f5825871e0236a87b937c659f3204e8f83a8b8))

## [1.20.3](https://github.com/amirkabiri/chvm/compare/v1.20.2...v1.20.3) (2026-12-14)

### 🐛 Bug Fixes

* surface known M50 and M80 Apple Silicon preview launch symptoms ([#497](https://github.com/amirkabiri/chvm/issues/497)) ([e853495](https://github.com/amirkabiri/chvm/commit/e8534959a3ccd7f0442ca5b11a2763e3c8bf229c))

### 📚 Documentation

* clarify Apple Silicon historical preview quickstart ([#487](https://github.com/amirkabiri/chvm/issues/487)) ([98e153a](https://github.com/amirkabiri/chvm/commit/98e153a9c6dba88695e57d48b21b01fb1dd73c27))
* define Firefox cleanup recovery test cases ([#489](https://github.com/amirkabiri/chvm/issues/489)) ([35dc27b](https://github.com/amirkabiri/chvm/commit/35dc27bf53466637dabc4c3ec2571ae6bd26e235))
* define the Windows helper same-tar admission checklist ([#482](https://github.com/amirkabiri/chvm/issues/482)) ([8a57035](https://github.com/amirkabiri/chvm/commit/8a57035b99abff2dad2c87e376a4450f809785cc))
* separate stock Ubuntu rendering from historical Chromium support ([#494](https://github.com/amirkabiri/chvm/issues/494)) ([1c95878](https://github.com/amirkabiri/chvm/commit/1c95878e65965d6d36622cf449f8a408b9a62d09))

### ✅ Tests

* exercise bundled Firefox install against a held provider lock ([#488](https://github.com/amirkabiri/chvm/issues/488)) ([302b23f](https://github.com/amirkabiri/chvm/commit/302b23fcd2ee5ee0018323607b8a54fe06f9503e))
* qualify an inert Firefox cleanup plan ([#485](https://github.com/amirkabiri/chvm/issues/485)) ([8d16f6b](https://github.com/amirkabiri/chvm/commit/8d16f6b3afe06ee2b6afa4608acc3b6c543107c3))
* qualify an inert Firefox no-replace staging move ([#490](https://github.com/amirkabiri/chvm/issues/490)) ([b04aa2e](https://github.com/amirkabiri/chvm/commit/b04aa2ed5177b0474d2c069e51f154200e6e7947))
* qualify the stock Chrome renderer on Ubuntu 24.04 ([#491](https://github.com/amirkabiri/chvm/issues/491)) ([8534dff](https://github.com/amirkabiri/chvm/commit/8534dff86e35f9116a4bb7a55b5c2b7bffed6b36))
* refuse uncertain Firefox staging records before cleanup ([#495](https://github.com/amirkabiri/chvm/issues/495)) ([d67780c](https://github.com/amirkabiri/chvm/commit/d67780cebb8ff227f39846ab1d9ca4cbc7589947))
* reject an extra inert helper at raw stable package admission ([#498](https://github.com/amirkabiri/chvm/issues/498)) ([1a70eed](https://github.com/amirkabiri/chvm/commit/1a70eedb4ff0924a34b46ee81f51deacf54b5ecc)), references [#295](https://github.com/amirkabiri/chvm/issues/295)
* reopen a partially removed inert Firefox staging tree ([#496](https://github.com/amirkabiri/chvm/issues/496)) ([f8d48e5](https://github.com/amirkabiri/chvm/commit/f8d48e50d644c7b96ca316e19cbd1c8742bf03c2))
* trace the stock Chrome GUI renderer on the same Ubuntu runner ([#493](https://github.com/amirkabiri/chvm/issues/493)) ([6441757](https://github.com/amirkabiri/chvm/commit/6441757876ea0ccc92d18d43af893a79e0b7fb39))
* verify an inert Firefox receipt through Linux descriptors ([#486](https://github.com/amirkabiri/chvm/issues/486)) ([9361520](https://github.com/amirkabiri/chvm/commit/9361520db125507fbecbf13f01a5bbf0d6137a6e))
* verify inert Windows helper package membership ([#483](https://github.com/amirkabiri/chvm/issues/483)) ([b9eef16](https://github.com/amirkabiri/chvm/commit/b9eef1685772b5aa85130cdbd442d6389ba872e3))

## [1.20.2](https://github.com/amirkabiri/chvm/compare/v1.20.1...v1.20.2) (2026-12-14)

### 🐛 Bug Fixes

* explain why detect does not show Google Chrome ([#481](https://github.com/amirkabiri/chvm/issues/481)) ([d9f3137](https://github.com/amirkabiri/chvm/commit/d9f31375aaf8b7cc21fab3e46da5f065ea264881))

### 📚 Documentation

* distinguish Apple Silicon preview installs from launches ([#476](https://github.com/amirkabiri/chvm/issues/476)) ([9e65db8](https://github.com/amirkabiri/chvm/commit/9e65db813c2e1cd9c333197fb0f937edd970aae1)), references [#142](https://github.com/amirkabiri/chvm/issues/142)
* distinguish shipped Firefox features from roadmap proposals ([#478](https://github.com/amirkabiri/chvm/issues/478)) ([1532f90](https://github.com/amirkabiri/chvm/commit/1532f90c2dae14f3510ec7b751fede4959655050))
* record stock Windows and Linux historical qualification scope ([#480](https://github.com/amirkabiri/chvm/issues/480)) ([8545002](https://github.com/amirkabiri/chvm/commit/85450023609c54643fd1eb9993d6abb0e4404f2e))

### ✅ Tests

* reject unlisted native members before package install ([#477](https://github.com/amirkabiri/chvm/issues/477)) ([55efd8b](https://github.com/amirkabiri/chvm/commit/55efd8b01b6b8763e21c1821f9a828172ff2f472)), references [#375](https://github.com/amirkabiri/chvm/issues/375)
* verify Chromium 92 direct Linux dependencies on Ubuntu 24.04 ([#479](https://github.com/amirkabiri/chvm/issues/479)) ([cec3f60](https://github.com/amirkabiri/chvm/commit/cec3f602cf27e5bbabac3e30f6b344a54194914b))

## [1.20.1](https://github.com/amirkabiri/chvm/compare/v1.20.0...v1.20.1) (2026-12-13)

### 🐛 Bug Fixes

* report unconfirmed Apple Silicon Chromium launch requests ([#470](https://github.com/amirkabiri/chvm/issues/470)) ([8f3d21e](https://github.com/amirkabiri/chvm/commit/8f3d21e8ed823dc95dcc583084b0a5ef59ba357a))

### 📚 Documentation

* distinguish Apple Silicon Early Access installs from runtime proof ([#464](https://github.com/amirkabiri/chvm/issues/464)) ([e801557](https://github.com/amirkabiri/chvm/commit/e801557ef461404ada8739ce9733e813c9249854))
* let desktop comparison users start without a checkout ([#463](https://github.com/amirkabiri/chvm/issues/463)) ([291fcfb](https://github.com/amirkabiri/chvm/commit/291fcfb3155e307cf858ed2fc621f4b1302941e0))
* show the supported Firefox ESR launch in the CLI guide ([#460](https://github.com/amirkabiri/chvm/issues/460)) ([2ea0ebb](https://github.com/amirkabiri/chvm/commit/2ea0ebbc9823506209c8545b3cf4c9fdb2591799))

## [1.20.0](https://github.com/amirkabiri/chvm/compare/v1.19.2...v1.20.0) (2026-12-13)

### ✨ Features

* detect installed Firefox on Apple Silicon without launching ([#459](https://github.com/amirkabiri/chvm/issues/459)) ([c5e5b4e](https://github.com/amirkabiri/chvm/commit/c5e5b4ebc8bd5e4dcdbaf5655c8141d31e09c228))

### 📚 Documentation

* define Windows install-only helper release gates ([#454](https://github.com/amirkabiri/chvm/issues/454)) ([ade57ba](https://github.com/amirkabiri/chvm/commit/ade57ba2bcfc4a2639c9beba40d9e195578e6fd4)), closes [#375](https://github.com/amirkabiri/chvm/issues/375)
* distinguish Apple Silicon Chromium exits from hangs ([#455](https://github.com/amirkabiri/chvm/issues/455)) ([7c2055b](https://github.com/amirkabiri/chvm/commit/7c2055b22682a7182c305e659a457712de62f3c4))

### ✅ Tests

* verify read-only sealed beta artifact bytes ([#450](https://github.com/amirkabiri/chvm/issues/450)) ([7c47027](https://github.com/amirkabiri/chvm/commit/7c47027477bb3e902485bff7f1a71d62f64fa423))

## [1.19.2](https://github.com/amirkabiri/chvm/compare/v1.19.1...v1.19.2) (2026-12-13)

### 🐛 Bug Fixes

* explain browser launch requests in feedback preview ([#449](https://github.com/amirkabiri/chvm/issues/449)) ([a32cbe1](https://github.com/amirkabiri/chvm/commit/a32cbe111850693177b16e23723611972e3da1ec))

### 📚 Documentation

* **cli:** name Safari and Edge in detect help ([#420](https://github.com/amirkabiri/chvm/issues/420)) ([7d9f371](https://github.com/amirkabiri/chvm/commit/7d9f371aca53f5362746a8a58e91b331acbed375))
* distinguish Apple Silicon catalog labels ([#424](https://github.com/amirkabiri/chvm/issues/424)) ([7a72e15](https://github.com/amirkabiri/chvm/commit/7a72e15bd224b11e101facc4f7e83465a0c5103c))
* link the released Apple Silicon preview ([#432](https://github.com/amirkabiri/chvm/issues/432)) ([8cb5ceb](https://github.com/amirkabiri/chvm/commit/8cb5cebf66ee6ab020509d0735ec12b4b6db4420))
* make desktop demo results easier to share ([#412](https://github.com/amirkabiri/chvm/issues/412)) ([dda6115](https://github.com/amirkabiri/chvm/commit/dda6115c4fc3c12f822b3b59515e0d0a205a6ada)), closes [#411](https://github.com/amirkabiri/chvm/issues/411)
* put the tested Playwright runner before setup ([#426](https://github.com/amirkabiri/chvm/issues/426)) ([5351b06](https://github.com/amirkabiri/chvm/commit/5351b06716a3c7b1bcfef752129b8b416f170d6b))
* show safe desktop comparison failure phases ([#409](https://github.com/amirkabiri/chvm/issues/409)) ([0ecfe0a](https://github.com/amirkabiri/chvm/commit/0ecfe0a37b5284504ee8676a5fdf2be053cd90bf)), closes [#408](https://github.com/amirkabiri/chvm/issues/408)
* surface the standalone Playwright quickstart ([#366](https://github.com/amirkabiri/chvm/issues/366)) ([1727965](https://github.com/amirkabiri/chvm/commit/17279654845d5074ad33d7c293cdc6bc9d1ba33e))

### ✅ Tests

* bind beta consumers and artifact to the exact run ([#429](https://github.com/amirkabiri/chvm/issues/429)) ([692525d](https://github.com/amirkabiri/chvm/commit/692525d452cea5dcfbfa18755c740ccddbf46737))
* detect replacement of a held preview-home directory ([#438](https://github.com/amirkabiri/chvm/issues/438)) ([c5ffe49](https://github.com/amirkabiri/chvm/commit/c5ffe49e84ab742d8623230bfd3789560ef6c902))
* qualify distinct preview-home siblings without mutation ([#430](https://github.com/amirkabiri/chvm/issues/430)) ([1939802](https://github.com/amirkabiri/chvm/commit/1939802a5bfa0430cd7793757ae59530d4df4631))
* reject signed wrong-version Firefox on Apple Silicon ([#434](https://github.com/amirkabiri/chvm/issues/434)) ([bc21a3b](https://github.com/amirkabiri/chvm/commit/bc21a3b0de80be237383b3a68b8c517bd96a5885))
* restrict beta preparation evidence to the marker diff ([#428](https://github.com/amirkabiri/chvm/issues/428)) ([f4ad400](https://github.com/amirkabiri/chvm/commit/f4ad4006e42de4737e6f61c4e63b91bbc44b01cf))
* validate read-only beta owner evidence ([#443](https://github.com/amirkabiri/chvm/issues/443)) ([1403c08](https://github.com/amirkabiri/chvm/commit/1403c08b57dce671b6dd37a7a604df8a9f4d4b45))
* verify beta source run and marker without writes ([#427](https://github.com/amirkabiri/chvm/issues/427)) ([fb65505](https://github.com/amirkabiri/chvm/commit/fb65505211cedcfdff9e73f965bef8bd93194f9c))
* verify pinned Windows offline dispatch with an inert fixture ([#444](https://github.com/amirkabiri/chvm/issues/444)) ([e9c0b96](https://github.com/amirkabiri/chvm/commit/e9c0b96679f394ac1391a9ce31ad475296f79065))
* verify signed Firefox ESR bytes on Apple Silicon ([#433](https://github.com/amirkabiri/chvm/issues/433)) ([6c5512b](https://github.com/amirkabiri/chvm/commit/6c5512b52f7eaab7496d8e99029ee713283b3449))

## [1.19.1](https://github.com/amirkabiri/chvm/compare/v1.19.0...v1.19.1) (2026-12-13)

### 🐛 Bug Fixes

* use a keyboard checklist for Early Access ([#398](https://github.com/amirkabiri/chvm/issues/398)) ([0b861ae](https://github.com/amirkabiri/chvm/commit/0b861ae3c3a2a7a023906b087f709b3e753cef95)), closes [#397](https://github.com/amirkabiri/chvm/issues/397)

## [1.19.0](https://github.com/amirkabiri/chvm/compare/v1.18.1...v1.19.0) (2026-12-12)

### ✨ Features

* add a persistent Early Access Program menu ([#393](https://github.com/amirkabiri/chvm/issues/393)) ([a99673b](https://github.com/amirkabiri/chvm/commit/a99673b2d53c709097010939eb631ec0a25b9a6e))

## [1.18.1](https://github.com/amirkabiri/chvm/compare/v1.18.0...v1.18.1) (2026-12-12)

### 🐛 Bug Fixes

* highlight the update notice and simplify top-level help ([#386](https://github.com/amirkabiri/chvm/issues/386)) ([39e2ad3](https://github.com/amirkabiri/chvm/commit/39e2ad36eafbf18c37257ed0db3dedbe84811eed)), closes [#385](https://github.com/amirkabiri/chvm/issues/385)

## [1.18.0](https://github.com/amirkabiri/chvm/compare/v1.17.0...v1.18.0) (2026-12-12)

### ✨ Features

* integrate Apple Silicon historical Chromium as a compatibility preview ([#379](https://github.com/amirkabiri/chvm/issues/379)) ([9772cbd](https://github.com/amirkabiri/chvm/commit/9772cbd7ba7b38fbaf7b761a6f929cc4188d273e)), closes [#142](https://github.com/amirkabiri/chvm/issues/142) [#353](https://github.com/amirkabiri/chvm/issues/353)

### ✅ Tests

* check the reviewed Mac beta instead of expecting an empty catalog ([25af5f0](https://github.com/amirkabiri/chvm/commit/25af5f0660cd1a1b88e716a1c896a504644c9293))
* verify universal Stable-first output in the sealed beta ([#370](https://github.com/amirkabiri/chvm/issues/370)) ([c9398b2](https://github.com/amirkabiri/chvm/commit/c9398b2c768d992611621f7e415a58fbe9b877a1))

## [1.17.0](https://github.com/amirkabiri/chvm/compare/v1.16.4...v1.17.0) (2026-12-12)

### ✨ Features

* open verified Firefox ESR on Linux x64 ([b0e939b](https://github.com/amirkabiri/chvm/commit/b0e939b6ac9bf5ccd01fe701b4b8c0db1fd1c0f0))

### 🐛 Bug Fixes

* **release:** include the Firefox inventory in the source-only rebuild ([13ffe45](https://github.com/amirkabiri/chvm/commit/13ffe459df42042743f53b31cf79dd3ea4b3f0ab))

### 📚 Documentation

* add the verified standalone Playwright recipe ([51a3e6a](https://github.com/amirkabiri/chvm/commit/51a3e6a31f4496a30105c63595ca84e195efe967))
* clarify recovery for ambiguous beta publishes ([47441c5](https://github.com/amirkabiri/chvm/commit/47441c56fbb8389fa12be1531a185c2a18c24151))
* define the managed Firefox launch gate ([99236e3](https://github.com/amirkabiri/chvm/commit/99236e33e5c781f6550d591200054ee4ca178842))
* distinguish Chromium Version Manager from CrewHaus ([cb92085](https://github.com/amirkabiri/chvm/commit/cb92085b1f963e58e1610d4f41b39a146762bb55))
* refresh the two-browser color-mix recipe ([3d5d6bb](https://github.com/amirkabiri/chvm/commit/3d5d6bbc22367727d51252a8569ad5789b35dea5))

### ✅ Tests

* build the Firefox launch tree verifier without wiring the CLI ([01c1b16](https://github.com/amirkabiri/chvm/commit/01c1b16cf02452b40ece49d8b3930ee92e968839))
* **docs:** verify the published CLI installs the legacy color-mix pin ([8d1d66d](https://github.com/amirkabiri/chvm/commit/8d1d66d9236ebe762a8129d16033a28520bf4c91))
* **firefox:** prove two fixture-owned ESR profiles coexist ([7b28f21](https://github.com/amirkabiri/chvm/commit/7b28f21b69389f114ded9fb6f88e8be49b86f4bb))
* **firefox:** stop passing the removed no-remote flag ([8d77510](https://github.com/amirkabiri/chvm/commit/8d7751094526df3ca619ee0a71c798595ecec1db))
* **playwright:** rehearse a project-local managed Chrome configuration ([76c2c01](https://github.com/amirkabiri/chvm/commit/76c2c0176afe4c3e0f22866bd079d1bf34b40694))
* rehearse the Playwright quickstart in a blank project ([5ebdda2](https://github.com/amirkabiri/chvm/commit/5ebdda2eaab58ea7064cd169bbf9c4bec347d827))
* **release:** bind beta policy to exact Git commit and tree ([de26a4f](https://github.com/amirkabiri/chvm/commit/de26a4f1db4151e1efcdc3f44fe82b831cea9c30))
* **release:** compare reviewed beta workflow files without publishing ([8913ccd](https://github.com/amirkabiri/chvm/commit/8913ccddec738135044424a24738fcf2d8726c91))
* **release:** pin beta source admission rejection cases ([99b2e98](https://github.com/amirkabiri/chvm/commit/99b2e98c9daef5b9553ad65249bedc1d9673258b))
* reproduce the pinned Firefox launch inventory ([ade66ca](https://github.com/amirkabiri/chvm/commit/ade66cad396b5878bb446adc4eb85b13a008961e))
* verify the exact managed Firefox launch tree ([b73a6b3](https://github.com/amirkabiri/chvm/commit/b73a6b3e2e39f385eb5e9a546a7fd6a943297766))

## [1.16.4](https://github.com/amirkabiri/chvm/compare/v1.16.3...v1.16.4) (2026-12-12)

### 🐛 Bug Fixes

* **feedback:** label the capped command timing bucket ([b73a36c](https://github.com/amirkabiri/chvm/commit/b73a36cf91a85b9d3fe96e892810d3716480f155))

### 📚 Documentation

* align fresh-install examples with the verified desktop pin ([4062606](https://github.com/amirkabiri/chvm/commit/4062606928a0d8796280c98b61344faf0be4b61a))

### ✅ Tests

* **preview:** verify the sealed Apple Silicon host beta catalog ([c8864dd](https://github.com/amirkabiri/chvm/commit/c8864dd7118be32d1e826ab1c9249dc2782770bf))

### 👷 CI/CD

* move Firefox smoke tests to stock Ubuntu 24.04 x64 ([9029f8e](https://github.com/amirkabiri/chvm/commit/9029f8eb42d5ea24b9bd01583da247bad5c27f67))
* prepare reviewed npm preview artifacts without manual dispatch ([#317](https://github.com/amirkabiri/chvm/issues/317)) ([a973dde](https://github.com/amirkabiri/chvm/commit/a973dde9f3ea60edb77ffce4204a4303ac2d75e1))
* **preview:** use native Apple Silicon for read-only push artifacts ([4ebc83a](https://github.com/amirkabiri/chvm/commit/4ebc83a7167af509f6b95f6c51a0590155ee08c1))
* use the proven direct npm CLI and classify beta failures ([#305](https://github.com/amirkabiri/chvm/issues/305)) ([64bb190](https://github.com/amirkabiri/chvm/commit/64bb190d804390bc0b7bc72947e38aa0c797c246))

## [1.16.3](https://github.com/amirkabiri/chvm/compare/v1.16.2...v1.16.3) (2026-12-11)

### 🐛 Bug Fixes

* keep showing a cached update while chvm is outdated ([#298](https://github.com/amirkabiri/chvm/issues/298)) ([af2fc6e](https://github.com/amirkabiri/chvm/commit/af2fc6e5b104d3dbdac909dbe70099f1553b06f8))

### ✅ Tests

* diagnose the npm beta auth path without publishing ([#302](https://github.com/amirkabiri/chvm/issues/302)) ([e3d06b3](https://github.com/amirkabiri/chvm/commit/e3d06b38d179d08fd2dc73706ec07ea0f149ff0a))
* prove GitHub beta requests without write access ([#300](https://github.com/amirkabiri/chvm/issues/300)) ([c482de7](https://github.com/amirkabiri/chvm/commit/c482de798dc39ecfa703b38c0e8af6affddbaf26))

### 👷 CI/CD

* publish reviewed sealed npm betas on owner request ([#301](https://github.com/amirkabiri/chvm/issues/301)) ([5cb4cf2](https://github.com/amirkabiri/chvm/commit/5cb4cf25652669396c01e49c05535bb1239bdff1))
* use a reviewed main push for npm beta publishing ([#303](https://github.com/amirkabiri/chvm/issues/303)) ([40699fa](https://github.com/amirkabiri/chvm/commit/40699fa6492028cf739eff3cef75ee3a96dfec9f))

## [1.16.2](https://github.com/amirkabiri/chvm/compare/v1.16.1...v1.16.2) (2026-12-10)

### 🐛 Bug Fixes

* make text-only feedback explicit ([#281](https://github.com/amirkabiri/chvm/issues/281)) ([2d3ba13](https://github.com/amirkabiri/chvm/commit/2d3ba13c100d73cbdc0a782de333caf1276287db))

### 📚 Documentation

* move the desktop quickstart past the Node 26 download fix ([#263](https://github.com/amirkabiri/chvm/issues/263)) ([32277e3](https://github.com/amirkabiri/chvm/commit/32277e33eef591120d1252dc3b79f0b00be8ba6d))

### ✅ Tests

* cover missing and empty records across parser probes ([#275](https://github.com/amirkabiri/chvm/issues/275)) ([54489c9](https://github.com/amirkabiri/chvm/commit/54489c9df3b80f03d15223fca12666c47e197989))
* isolate Windows diagnostics JSON from stock Edge ([#267](https://github.com/amirkabiri/chvm/issues/267)) ([1d7ec52](https://github.com/amirkabiri/chvm/commit/1d7ec52548177cfb99d7043c5cf585dd3a792180))

## [1.16.1](https://github.com/amirkabiri/chvm/compare/v1.16.0...v1.16.1) (2026-12-10)

### 📚 Documentation

* explain feedback and optional diagnostic history ([#260](https://github.com/amirkabiri/chvm/issues/260)) ([a618216](https://github.com/amirkabiri/chvm/commit/a618216c9d3742b78771267bbc7683fdac9b38b5))

## [1.16.0](https://github.com/amirkabiri/chvm/compare/v1.15.0...v1.16.0) (2026-12-10)

### ✨ Features

* attach optional private command history to feedback on Linux ([efb0b37](https://github.com/amirkabiri/chvm/commit/efb0b37bc2097c96dfdfc8e45ef3f30364fc62fe)), closes [#252](https://github.com/amirkabiri/chvm/issues/252)

## [1.15.0](https://github.com/amirkabiri/chvm/compare/v1.14.0...v1.15.0) (2026-12-10)

### ✨ Features

* show cached chvm updates without blocking the CLI ([425e389](https://github.com/amirkabiri/chvm/commit/425e389901da80d3f79c614df21417a70585ff9b))

### 👷 CI/CD

* add opt-in npm previews for reviewed pull requests ([3d076e0](https://github.com/amirkabiri/chvm/commit/3d076e01384248511d5ffac27b2a10eb0c03e6bf))

## [1.14.0](https://github.com/amirkabiri/chvm/compare/v1.13.0...v1.14.0) (2026-12-10)

### ✨ Features

* add opt-in Sentry reporting and CLI feedback ([#249](https://github.com/amirkabiri/chvm/issues/249)) ([9033c88](https://github.com/amirkabiri/chvm/commit/9033c88d9a4059d8673c2fee9ce3c85d52d3a534))

## [1.13.0](https://github.com/amirkabiri/chvm/compare/v1.12.2...v1.13.0) (2026-12-09)

### ✨ Features

* **cli:** add installer-aware chvm upgrade ([#241](https://github.com/amirkabiri/chvm/issues/241)) ([0ffcda2](https://github.com/amirkabiri/chvm/commit/0ffcda2d7c39c4c3aba63e81bc42327f92421da3))

## [1.12.2](https://github.com/amirkabiri/chvm/compare/v1.12.1...v1.12.2) (2026-12-09)

### 🐛 Bug Fixes

* restore catalog requests on newer Node runtimes ([#251](https://github.com/amirkabiri/chvm/issues/251)) ([0fdf24a](https://github.com/amirkabiri/chvm/commit/0fdf24a58f719c152e0ec58c94b8bfca77807dca)), closes [#242](https://github.com/amirkabiri/chvm/issues/242)

## [1.12.1](https://github.com/amirkabiri/chvm/compare/v1.12.0...v1.12.1) (2026-12-09)

### 🐛 Bug Fixes

* **lock:** keep the command error when lock cleanup also fails ([#234](https://github.com/amirkabiri/chvm/issues/234)) ([73511c0](https://github.com/amirkabiri/chvm/commit/73511c03136d4fcd972d27825c8b373dbd87c6c2))

## [1.12.0](https://github.com/amirkabiri/chvm/compare/v1.11.8...v1.12.0) (2026-12-08)

### ✨ Features

* add Firefox ESR 153.9.0 for Linux x64 ([f1883d4](https://github.com/amirkabiri/chvm/commit/f1883d4a998759f297a7b6b36734b31c9443b36b))

## [1.11.8](https://github.com/amirkabiri/chvm/compare/v1.11.7...v1.11.8) (2026-12-08)

### 📚 Documentation

* clarify historical Mac bundle staging requirements ([#208](https://github.com/amirkabiri/chvm/issues/208)) ([22121df](https://github.com/amirkabiri/chvm/commit/22121df98978b48bc6aae29ab88b09e046413424))

## [1.11.7](https://github.com/amirkabiri/chvm/compare/v1.11.6...v1.11.7) (2026-12-07)

### 🐛 Bug Fixes

* bound Chromium installation registry reads and writes ([270e86a](https://github.com/amirkabiri/chvm/commit/270e86ad37fee621baa0ba6d7c7253aea14b9609))

## [1.11.6](https://github.com/amirkabiri/chvm/compare/v1.11.5...v1.11.6) (2026-12-07)

### 🐛 Bug Fixes

* bound reads of cached Chromium catalogs ([#193](https://github.com/amirkabiri/chvm/issues/193)) ([c7c1d31](https://github.com/amirkabiri/chvm/commit/c7c1d315c03998e4e0065672f6546e400b85376d))

## [1.11.5](https://github.com/amirkabiri/chvm/compare/v1.11.4...v1.11.5) (2026-12-07)

### 🐛 Bug Fixes

* cap Chromium snapshot archive transfer time ([#191](https://github.com/amirkabiri/chvm/issues/191)) ([948c814](https://github.com/amirkabiri/chvm/commit/948c814cd00366a94f40a09deeab2abad8c84d0e))

## [1.11.4](https://github.com/amirkabiri/chvm/compare/v1.11.3...v1.11.4) (2026-12-07)

### 🐛 Bug Fixes

* limit Chromium snapshot metadata wait ([#184](https://github.com/amirkabiri/chvm/issues/184)) ([b8f9327](https://github.com/amirkabiri/chvm/commit/b8f93277b25c6ee9fc0499d3b48a03c30a5fec5f))

## [1.11.3](https://github.com/amirkabiri/chvm/compare/v1.11.2...v1.11.3) (2026-12-07)

### 🐛 Bug Fixes

* bound decoded Chromium catalog downloads ([#183](https://github.com/amirkabiri/chvm/issues/183)) ([1b2b4f9](https://github.com/amirkabiri/chvm/commit/1b2b4f92e65f5761bb6925ac97aed0551f91bd9f))

## [1.11.2](https://github.com/amirkabiri/chvm/compare/v1.11.1...v1.11.2) (2026-12-07)

### 🐛 Bug Fixes

* time out slow Chromium catalog downloads ([#182](https://github.com/amirkabiri/chvm/issues/182)) ([7ccaf7e](https://github.com/amirkabiri/chvm/commit/7ccaf7ed7cd10c6572bbf09a1801963c5fe87107))

## [1.11.1](https://github.com/amirkabiri/chvm/compare/v1.11.0...v1.11.1) (2026-12-07)

### 🐛 Bug Fixes

* reject ambiguous Firefox application metadata ([#180](https://github.com/amirkabiri/chvm/issues/180)) ([b3204eb](https://github.com/amirkabiri/chvm/commit/b3204eb8140996636881e180135e4ae4e936df0f))

## [1.11.0](https://github.com/amirkabiri/chvm/compare/v1.10.13...v1.11.0) (2026-12-06)

### ✨ Features

* add Firefox 153.8.0 ESR for Linux x64 ([#177](https://github.com/amirkabiri/chvm/issues/177)) ([5a53527](https://github.com/amirkabiri/chvm/commit/5a53527f3e7543058d978c4ccc657a2bda40254b))

## [1.10.13](https://github.com/amirkabiri/chvm/compare/v1.10.12...v1.10.13) (2026-12-06)

### 🐛 Bug Fixes

* distinguish unreadable Chromium registry from missing state ([4a97f61](https://github.com/amirkabiri/chvm/commit/4a97f61f32355371afbd803acc6ab1d66c2a0911))

## [1.10.12](https://github.com/amirkabiri/chvm/compare/v1.10.11...v1.10.12) (2026-12-06)

### 🐛 Bug Fixes

* revalidate Chromium receipts before registry mutations ([f2b4f86](https://github.com/amirkabiri/chvm/commit/f2b4f86a51041c68194b788e6dc3619f8213efcd))

## [1.10.11](https://github.com/amirkabiri/chvm/compare/v1.10.10...v1.10.11) (2026-12-06)

### 🐛 Bug Fixes

* match only whole Chromium version components ([f5ebd4b](https://github.com/amirkabiri/chvm/commit/f5ebd4bdc50e844a68f41e9fa9f21eb478f3a278))

## [1.10.10](https://github.com/amirkabiri/chvm/compare/v1.10.9...v1.10.10) (2026-12-06)

### 🐛 Bug Fixes

* **cache:** isolate Chromium catalogs by manifest target ([#162](https://github.com/amirkabiri/chvm/issues/162)) ([e3e73a1](https://github.com/amirkabiri/chvm/commit/e3e73a127ed2784864b33b3839cfb38d660ddbc8))

## [1.10.9](https://github.com/amirkabiri/chvm/compare/v1.10.8...v1.10.9) (2026-12-06)

### 🐛 Bug Fixes

* list recorded Chromium installs when they are not in the catalog ([b56a159](https://github.com/amirkabiri/chvm/commit/b56a159e6af53a2266113ab282f836dd10934efb))

## [1.10.8](https://github.com/amirkabiri/chvm/compare/v1.10.7...v1.10.8) (2026-12-06)

### 📚 Documentation

* surface the Apple Silicon historical coverage boundary ([dba3e9a](https://github.com/amirkabiri/chvm/commit/dba3e9ac3ea5f8fe61f16e4ff58a5cd03a4e7eb4))

## [1.10.7](https://github.com/amirkabiri/chvm/compare/v1.10.6...v1.10.7) (2026-12-06)

### 🐛 Bug Fixes

* honor the Chromium install lock retry budget ([5b71c7f](https://github.com/amirkabiri/chvm/commit/5b71c7fa7da4579639386e55fc123d1cbad6592a))

## [1.10.6](https://github.com/amirkabiri/chvm/compare/v1.10.5...v1.10.6) (2026-12-06)

### 🐛 Bug Fixes

* honor quiet mode for ordinary Chromium snapshot installs ([137c92e](https://github.com/amirkabiri/chvm/commit/137c92e9292a8f20cc7a9ff151e3c265425cf9e4))

## [1.10.5](https://github.com/amirkabiri/chvm/compare/v1.10.4...v1.10.5) (2026-12-06)

### 🐛 Bug Fixes

* verify Chromium snapshot transfers before extraction ([768dc37](https://github.com/amirkabiri/chvm/commit/768dc37c35b68b519d48bc30ef64a3c1b39fc186))

## [1.10.4](https://github.com/amirkabiri/chvm/compare/v1.10.3...v1.10.4) (2026-12-06)

### 🐛 Bug Fixes

* validate exact Chromium snapshot archive metadata ([d104fdc](https://github.com/amirkabiri/chvm/commit/d104fdc2a4c9d55ee1563c3aa4cabfc255137114))

## [1.10.3](https://github.com/amirkabiri/chvm/compare/v1.10.2...v1.10.3) (2026-12-06)

### 🐛 Bug Fixes

* handle interrupted Chromium snapshot downloads ([2a19e53](https://github.com/amirkabiri/chvm/commit/2a19e536b9fc82b8cfa83f3f87dfab9e6636a55f))

## [1.10.2](https://github.com/amirkabiri/chvm/compare/v1.10.1...v1.10.2) (2026-12-06)

### 🐛 Bug Fixes

* **install:** refuse snapshot reuse with --no-cache ([#122](https://github.com/amirkabiri/chvm/issues/122)) ([75f5850](https://github.com/amirkabiri/chvm/commit/75f5850a15f62cb7af8611568ffca071434311ce)), closes [#6](https://github.com/amirkabiri/chvm/issues/6)

## [1.10.1](https://github.com/amirkabiri/chvm/compare/v1.10.0...v1.10.1) (2026-12-06)

### 🐛 Bug Fixes

* **ls:** reject an invalid installed registry without changing receipts ([#118](https://github.com/amirkabiri/chvm/issues/118)) ([c06c33b](https://github.com/amirkabiri/chvm/commit/c06c33b4082d4144361bff84370bcaaf21b89d1e))

## [1.10.0](https://github.com/amirkabiri/chvm/compare/v1.9.1...v1.10.0) (2026-12-06)

### ✨ Features

* **ls:** show exact Chromium snapshot versions and revisions ([#113](https://github.com/amirkabiri/chvm/issues/113)) ([06fcf82](https://github.com/amirkabiri/chvm/commit/06fcf82121463b0d88ce1b9d913dd73f00e89af9))

## [1.9.1](https://github.com/amirkabiri/chvm/compare/v1.9.0...v1.9.1) (2026-12-06)

### 🐛 Bug Fixes

* **catalog:** reject damaged local Chromium catalogs ([#112](https://github.com/amirkabiri/chvm/issues/112)) ([458c05f](https://github.com/amirkabiri/chvm/commit/458c05f1ee8c7c7ee0067374a74db431fdde2ced))

## [1.9.0](https://github.com/amirkabiri/chvm/compare/v1.8.7...v1.9.0) (2026-12-06)

### ✨ Features

* **research:** add an isolated Windows historical snapshot pilot ([#110](https://github.com/amirkabiri/chvm/issues/110)) ([43a2f8e](https://github.com/amirkabiri/chvm/commit/43a2f8e1f78368e93d20f812c3b90854f753e33a))

## [1.8.7](https://github.com/amirkabiri/chvm/compare/v1.8.6...v1.8.7) (2026-12-06)

### 🐛 Bug Fixes

* **install:** keep snapshot receipts independent of the working directory ([#105](https://github.com/amirkabiri/chvm/issues/105)) ([7df0231](https://github.com/amirkabiri/chvm/commit/7df0231827dbf02d6ad628b396d72a7990e323d7))

## [1.8.6](https://github.com/amirkabiri/chvm/compare/v1.8.5...v1.8.6) (2026-12-06)

### 🐛 Bug Fixes

* **storage:** preserve prior Chromium receipts on write failure ([#103](https://github.com/amirkabiri/chvm/issues/103)) ([e51f926](https://github.com/amirkabiri/chvm/commit/e51f9267899b6e1e43de120fcee7fa91a43c3545))

## [1.8.5](https://github.com/amirkabiri/chvm/compare/v1.8.4...v1.8.5) (2026-12-06)

### 🐛 Bug Fixes

* **install:** preflight fresh Chromium snapshot destinations ([#99](https://github.com/amirkabiri/chvm/issues/99)) ([402ca54](https://github.com/amirkabiri/chvm/commit/402ca5446d1288356a96c983c015948853ef3d0e))

## [1.8.4](https://github.com/amirkabiri/chvm/compare/v1.8.3...v1.8.4) (2026-12-06)

### 🐛 Bug Fixes

* **install:** validate cached Chromium snapshots before reuse ([#97](https://github.com/amirkabiri/chvm/issues/97)) ([65b78c4](https://github.com/amirkabiri/chvm/commit/65b78c424e00676a196fb998eb58dee73301fe52))

## [1.8.3](https://github.com/amirkabiri/chvm/compare/v1.8.2...v1.8.3) (2026-12-06)

### 🐛 Bug Fixes

* **open:** validate the selected managed snapshot before launch ([#96](https://github.com/amirkabiri/chvm/issues/96)) ([3859e31](https://github.com/amirkabiri/chvm/commit/3859e319f058cd2e3b0fceeb62681339f3bd65fe))

## [1.8.2](https://github.com/amirkabiri/chvm/compare/v1.8.1...v1.8.2) (2026-12-06)

### 🐛 Bug Fixes

* **uninstall:** restrict cleanup to the selected managed snapshot ([#95](https://github.com/amirkabiri/chvm/issues/95)) ([8eea65b](https://github.com/amirkabiri/chvm/commit/8eea65b943af6bbc00b3e9338824877e2e964272))

## [1.8.1](https://github.com/amirkabiri/chvm/compare/v1.8.0...v1.8.1) (2026-12-06)

### 🐛 Bug Fixes

* **which:** reject ambiguous Chromium registry records ([#94](https://github.com/amirkabiri/chvm/issues/94)) ([0e52a12](https://github.com/amirkabiri/chvm/commit/0e52a12a628a30f4dac51b6d20c649b8f4372796))

## [1.8.0](https://github.com/amirkabiri/chvm/compare/v1.7.3...v1.8.0) (2026-12-05)

### ✨ Features

* manage two exact Chrome for Testing builds side by side ([#82](https://github.com/amirkabiri/chvm/issues/82)) ([7e0ea40](https://github.com/amirkabiri/chvm/commit/7e0ea4047892981ee7ef9f8a02271a8e18121ebe))

## [1.7.3](https://github.com/amirkabiri/chvm/compare/v1.7.2...v1.7.3) (2026-12-05)

### 📚 Documentation

* guide users to a verified first browser reproduction ([#78](https://github.com/amirkabiri/chvm/issues/78)) ([5ce37d7](https://github.com/amirkabiri/chvm/commit/5ce37d78b39d8ace2697c244798b2d15ee833548))

### 👷 CI/CD

* publish only the verified same-run npm archive ([#76](https://github.com/amirkabiri/chvm/issues/76)) ([f8618bb](https://github.com/amirkabiri/chvm/commit/f8618bb75d0f86698c043dae0a2a3d08694bc6d9))
* rehearse pre-tag acceptance of the exact release archive ([#72](https://github.com/amirkabiri/chvm/issues/72)) ([fe108c7](https://github.com/amirkabiri/chvm/commit/fe108c7adaba0494a01b4f2ccc2075039561b515))
* rehearse rejecting candidates that become stale before publication ([#74](https://github.com/amirkabiri/chvm/issues/74)) ([c34f4cd](https://github.com/amirkabiri/chvm/commit/c34f4cd981b23f64e4cc6bc48471b35ea4a0cfa2))
* rehearse the exact same-run release handoff ([#75](https://github.com/amirkabiri/chvm/issues/75)) ([d4bb22c](https://github.com/amirkabiri/chvm/commit/d4bb22c8fa167bff68b5ab2d4ee7a65f7aa2f807))
* stage an exact release candidate from main without publishing ([#73](https://github.com/amirkabiri/chvm/issues/73)) ([6521e59](https://github.com/amirkabiri/chvm/commit/6521e59e29dec522f56ff307a2470fda96f87aff))

## [1.7.2](https://github.com/amirkabiri/chvm/compare/v1.7.1...v1.7.2) (2026-12-05)

### 📚 Documentation

* add a copyable E2E example using chvm from npm ([#66](https://github.com/amirkabiri/chvm/issues/66)) ([012cc76](https://github.com/amirkabiri/chvm/commit/012cc76397835cb58f7db8a1f555e3aa4f422965))

### 👷 CI/CD

* shadow a real-history release candidate across all three OSes ([#62](https://github.com/amirkabiri/chvm/issues/62)) ([fd2719d](https://github.com/amirkabiri/chvm/commit/fd2719d61072ddde465ce2172f3e5955257060f2))

## [1.7.1](https://github.com/amirkabiri/chvm/compare/v1.7.0...v1.7.1) (2026-12-05)

### 📚 Documentation

* document released Firefox and system-browser commands ([#61](https://github.com/amirkabiri/chvm/issues/61)) ([6384a3f](https://github.com/amirkabiri/chvm/commit/6384a3fefb63921a32f66be2552cfdc0a06d9b78))

## [1.7.0](https://github.com/amirkabiri/chvm/compare/v1.6.0...v1.7.0) (2026-12-05)

### ✨ Features

* preview managed Firefox ESR on Linux x64 ([#57](https://github.com/amirkabiri/chvm/issues/57)) ([f1e9670](https://github.com/amirkabiri/chvm/commit/f1e9670f2b9ee71c672e829447a11519ccb49fba))

## [1.6.0](https://github.com/amirkabiri/chvm/compare/v1.5.3...v1.6.0) (2026-12-05)

### ✨ Features

* report preinstalled Edge and Safari without launching them ([#58](https://github.com/amirkabiri/chvm/issues/58)) ([5a0ce67](https://github.com/amirkabiri/chvm/commit/5a0ce675e21ecafe00b2278edd8326f4d797fcb8))

## [1.5.3](https://github.com/amirkabiri/chvm/compare/v1.5.2...v1.5.3) (2026-12-05)

### 📚 Documentation

* publish the Chromium CSS comparison and verified coverage ([#52](https://github.com/amirkabiri/chvm/issues/52)) ([5c023ae](https://github.com/amirkabiri/chvm/commit/5c023aea563b93faa6ace153cd9e92add33e34eb))

### ✅ Tests

* verify official Firefox ESR rendering on Linux x64 ([#51](https://github.com/amirkabiri/chvm/issues/51)) ([0bec948](https://github.com/amirkabiri/chvm/commit/0bec948fd860d6dc3d96752d1a561ea01dd2950b))
* verify read-only Edge and Safari discovery ([#54](https://github.com/amirkabiri/chvm/issues/54)) ([893ac00](https://github.com/amirkabiri/chvm/commit/893ac008c5cf5a964590cf69333956732f574403))

### 👷 CI/CD

* rehearse the same release tarball across all three OSes ([#56](https://github.com/amirkabiri/chvm/issues/56)) ([d97a81e](https://github.com/amirkabiri/chvm/commit/d97a81e3d4907ff403069a1ebc5d298662851170))
* restore pages for the already verified npm releases ([#55](https://github.com/amirkabiri/chvm/issues/55)) ([8256dd9](https://github.com/amirkabiri/chvm/commit/8256dd98ee2ec5646ea6c4c397c4b1addbb4cda6))

## [1.5.2](https://github.com/amirkabiri/chvm/compare/v1.5.1...v1.5.2) (2026-12-05)

### 🐛 Bug Fixes

* launch managed Chromium with literal native arguments ([#47](https://github.com/amirkabiri/chvm/issues/47)) ([079fee0](https://github.com/amirkabiri/chvm/commit/079fee0956cc850337e434e5fabfbc05a30e7ec4))

### ✅ Tests

* verify the CSS color-mix fallback on Chromium 108 and 138 ([#46](https://github.com/amirkabiri/chvm/issues/46)) ([2a29ae8](https://github.com/amirkabiri/chvm/commit/2a29ae8f48131a96720159d3ffb31a8e3dc81a3d))

## [1.5.1](https://github.com/amirkabiri/chvm/compare/v1.5.0...v1.5.1) (2026-12-05)

### 📚 Documentation

* verify the pinned Windows and macOS quick start ([#45](https://github.com/amirkabiri/chvm/issues/45)) ([600f258](https://github.com/amirkabiri/chvm/commit/600f25808be884bf2b69c1c2d82eeb1fbb2d22c3))

## [1.5.0](https://github.com/amirkabiri/chvm/compare/v1.4.3...v1.5.0) (2026-12-05)

### ✨ Features

* preview managed Chrome for Testing on Linux x64 ([#43](https://github.com/amirkabiri/chvm/issues/43)) ([001b36d](https://github.com/amirkabiri/chvm/commit/001b36d67ddc1beb9a53ea7d8540bba120913218))

### 👷 CI/CD

* wait for exact registry integrity after npm publishes ([#44](https://github.com/amirkabiri/chvm/issues/44)) ([66acf3e](https://github.com/amirkabiri/chvm/commit/66acf3e6be2a38e82ed6e4c39a04c2fb5dd81cfe))

## [1.4.3](https://github.com/amirkabiri/chvm/compare/v1.4.2...v1.4.3) (2026-12-05)

### 🐛 Bug Fixes

* preserve exact Chromium revisions through open ([#42](https://github.com/amirkabiri/chvm/issues/42)) ([516271a](https://github.com/amirkabiri/chvm/commit/516271a2a6f8ce09b6694c60c08050d9cdab9fc3)), closes [#31](https://github.com/amirkabiri/chvm/issues/31)

### 👷 CI/CD

* discover and type-check the entire offline test suite ([#39](https://github.com/amirkabiri/chvm/issues/39)) ([f7e6317](https://github.com/amirkabiri/chvm/commit/f7e63170d856fdb260455da5278f6570a107f170))
* publish the verified versioned npm tarball by file path ([#41](https://github.com/amirkabiri/chvm/issues/41)) ([1c2b668](https://github.com/amirkabiri/chvm/commit/1c2b66899fed670367c7ed831e6bd00156a95f0d)), closes [#12](https://github.com/amirkabiri/chvm/issues/12)

## [1.4.2](https://github.com/amirkabiri/chvm/compare/v1.4.1...v1.4.2) (2026-12-05)

### 🐛 Bug Fixes

* honor debug logging and restore offline lock tests ([#38](https://github.com/amirkabiri/chvm/issues/38)) ([fe7eb05](https://github.com/amirkabiri/chvm/commit/fe7eb0593921035fba4d2e8cf443cafb5b112a87))

### ✅ Tests

* restore offline downloader and installer unit checks ([#37](https://github.com/amirkabiri/chvm/issues/37)) ([625c8a4](https://github.com/amirkabiri/chvm/commit/625c8a4ae7fedb4217f79dd24772e5c9b90f38ec))
* restore offline mapping and platform checks ([#36](https://github.com/amirkabiri/chvm/issues/36)) ([15b3a14](https://github.com/amirkabiri/chvm/commit/15b3a140960723a0b580a9c77709291c5346556e))

## [1.4.1](https://github.com/amirkabiri/chvm/compare/v1.4.0...v1.4.1) (2026-12-05)

### 🐛 Bug Fixes

* verify the browser executable before promoting an installation ([#35](https://github.com/amirkabiri/chvm/issues/35)) ([0d544b4](https://github.com/amirkabiri/chvm/commit/0d544b4a11b9ce19500ea930104b3cfb774d38b1))

### ✅ Tests

* verify an exact supplied npm tarball before offline smoke ([#33](https://github.com/amirkabiri/chvm/issues/33)) ([4bdfb10](https://github.com/amirkabiri/chvm/commit/4bdfb10fe8a06bc006808f03d1c91fb1022f3b28))

### 👷 CI/CD

* require the three-OS CLI matrix before release ([#32](https://github.com/amirkabiri/chvm/issues/32)) ([f46eac8](https://github.com/amirkabiri/chvm/commit/f46eac84ce132629cc615231065758f653d17b0f))

## [1.4.0](https://github.com/amirkabiri/chvm/compare/v1.3.2...v1.4.0) (2026-12-05)

### ✨ Features

* locate an exact installed Chromium executable ([#29](https://github.com/amirkabiri/chvm/issues/29)) ([d15e370](https://github.com/amirkabiri/chvm/commit/d15e3702f84036d1ff60f9521d018a90b18f2dfd))

## [1.3.2](https://github.com/amirkabiri/chvm/compare/v1.3.1...v1.3.2) (2026-12-05)

### 🐛 Bug Fixes

* retain a valid catalog when a managed-platform response is empty ([#28](https://github.com/amirkabiri/chvm/issues/28)) ([a39f2a0](https://github.com/amirkabiri/chvm/commit/a39f2a0d6b906903d3dcad8b415c154334e73c04))

## [1.3.1](https://github.com/amirkabiri/chvm/compare/v1.3.0...v1.3.1) (2026-12-05)

### 📚 Documentation

* pin the Chromium snapshot verified on macOS and Windows ([#27](https://github.com/amirkabiri/chvm/issues/27)) ([6ce48ea](https://github.com/amirkabiri/chvm/commit/6ce48ea031d1e3ccbfd961a053c823434d576bce))

### ✅ Tests

* verify packaged Chromium on macOS ARM64 and Windows x64 ([#25](https://github.com/amirkabiri/chvm/issues/25)) ([5f0ffe2](https://github.com/amirkabiri/chvm/commit/5f0ffe2323743765268b6df0f32b39a3faf76b1c)), closes [#23](https://github.com/amirkabiri/chvm/issues/23)

## [1.3.0](https://github.com/amirkabiri/chvm/compare/v1.2.5...v1.3.0) (2026-12-05)

### ✨ Features

* respect proxy settings for chvm HTTP requests ([#26](https://github.com/amirkabiri/chvm/issues/26)) ([5faefaa](https://github.com/amirkabiri/chvm/commit/5faefaa39b1f914a9abfb5cdada79c344cd61ff3)), closes [#20](https://github.com/amirkabiri/chvm/issues/20)

## [1.2.5](https://github.com/amirkabiri/chvm/compare/v1.2.4...v1.2.5) (2026-12-05)

### 📚 Documentation

* fix quick start for the versions chvm actually lists ([#24](https://github.com/amirkabiri/chvm/issues/24)) ([d3d0d8b](https://github.com/amirkabiri/chvm/commit/d3d0d8b5ac7f368d357b9480496d2abb39dcaa83))

## [1.2.4](https://github.com/amirkabiri/chvm/compare/v1.2.3...v1.2.4) (2026-12-05)

### 🐛 Bug Fixes

* honor update --force and safely reuse the manifest cache ([#22](https://github.com/amirkabiri/chvm/issues/22)) ([f33095c](https://github.com/amirkabiri/chvm/commit/f33095ce04946ec075ccf5cafeedcbef83dcd2fc))

## [1.2.3](https://github.com/amirkabiri/chvm/compare/v1.2.2...v1.2.3) (2026-12-05)

### 🐛 Bug Fixes

* resolve Chromium revisions and auto-install without a shell ([f42af04](https://github.com/amirkabiri/chvm/commit/f42af04cb691d03bcf41af2c2310953192ad561c))

### ✅ Tests

* assert empty JSON before the first manifest update ([4605a7b](https://github.com/amirkabiri/chvm/commit/4605a7b1cd3a67d36069f11b2025555c371b25b0))
* cover offline uninstall behavior ([1679355](https://github.com/amirkabiri/chvm/commit/1679355f5025f14eb2e892bfe775c8465b4edd57))
* exercise bundled CLI help and listing offline ([954aaf0](https://github.com/amirkabiri/chvm/commit/954aaf0a44e4c50607a33a4fa8fa48b68b6a776e))
* preserve exact versions in CLI JSON output ([5268292](https://github.com/amirkabiri/chvm/commit/52682921545ea2ef7c7628612a89218e8884614a))
* verify the npm package on Linux, macOS, and Windows ([ececbcb](https://github.com/amirkabiri/chvm/commit/ececbcb22b265e116fd2ff66246afc62c7c7cb6f))

### 👷 CI/CD

* stop publishing releases for test and CI maintenance ([7f698d5](https://github.com/amirkabiri/chvm/commit/7f698d56ab90a9fc6ddb65745e71b18070bb9cfb))

## [1.2.2](https://github.com/amirkabiri/chvm/compare/v1.2.1...v1.2.2) (2026-12-04)

### 🐛 Bug Fixes

* await manifest fetch in update command ([f432904](https://github.com/amirkabiri/chvm/commit/f432904b6290c176e4fe0616456cab7d3a78ffcb))
* preserve the manifest cache on failed updates ([c1cb77c](https://github.com/amirkabiri/chvm/commit/c1cb77c6c67ed49de708c3860f0d494dec43b1a6))

### 👷 CI/CD

* use a supported npm CLI for trusted publishing ([0485b65](https://github.com/amirkabiri/chvm/commit/0485b6566cafb6b525f50db9ff7980040ecf73f6))

## [1.2.1](https://github.com/amirkabiri/chvm/compare/v1.2.0...v1.2.1) (2026-02-13)

### 📚 Documentation

* add windows support to readme ([ef47f9b](https://github.com/amirkabiri/chvm/commit/ef47f9b12116cf68d29814e1551bdfd7a84ec222))

## [1.2.0](https://github.com/amirkabiri/chvm/compare/v1.1.12...v1.2.0) (2026-02-13)

### ✨ Features

* **platform:** add Windows support and improve cross platform handling ([3f91e99](https://github.com/amirkabiri/chvm/commit/3f91e99ddf403f0a206451859a5fac8aedca4e18))
* windows support ([255029e](https://github.com/amirkabiri/chvm/commit/255029e8d090cdaf6bd057b706fe9674f7cdb1b8))

### ♻️ Code Refactoring

* **platform:** use platform-check library and simplify fetchRevisionMetadata ([d5b2f49](https://github.com/amirkabiri/chvm/commit/d5b2f497cfa22456ce2fe877db4523ccce551cd9))

## [1.1.12](https://github.com/amirkabiri/chvm/compare/v1.1.11...v1.1.12) (2025-12-05)

### 🐛 Bug Fixes

* remove dependency to unzip command ([477026d](https://github.com/amirkabiri/chvm/commit/477026dd0e8cc26b3e310bc6f51ce8bce5752576))

### 👷 CI/CD

* disable audit in pipeline temporarily ([4dcb280](https://github.com/amirkabiri/chvm/commit/4dcb280e7230be52c47cd67cd3e4d4d1db08da1b))

## [1.1.11](https://github.com/amirkabiri/chvm/compare/v1.1.10...v1.1.11) (2025-11-06)

### ♻️ Code Refactoring

* remove unused function ([3706f33](https://github.com/amirkabiri/chvm/commit/3706f334604f4233b3cc19ea7747303a1a39eb12))

## [1.1.10](https://github.com/amirkabiri/chvm/compare/v1.1.9...v1.1.10) (2025-11-06)

### 🐛 Bug Fixes

* github releases ([9e5455d](https://github.com/amirkabiri/chvm/commit/9e5455d14853f4f5db6e9876bd224fbc410d71a3))

## [1.1.9](https://github.com/amirkabiri/chvm/compare/v1.1.8...v1.1.9) (2025-11-06)

### 🐛 Bug Fixes

* automatic version bump in package.json and dependency list optimization fixed ([ae64198](https://github.com/amirkabiri/chvm/commit/ae64198a8e4a9681ba0339e3a228628a21368d96))

## [1.1.8](https://github.com/amirkabiri/chvm/compare/v1.1.7...v1.1.8) (2025-11-06)

### 🐛 Bug Fixes

* don't upload root package.json to npm ([c3be049](https://github.com/amirkabiri/chvm/commit/c3be0497061f743cadd371b9350d5908c29dc15c))

## [1.1.7](https://github.com/amirkabiri/chvm/compare/v1.1.6...v1.1.7) (2025-11-06)

### 🐛 Bug Fixes

* update manifest URL to point to the main branch ([8eebd30](https://github.com/amirkabiri/chvm/commit/8eebd302e1772f6dd3101af950084147f842f225))

## [1.1.6](https://github.com/amirkabiri/chvm/compare/v1.1.5...v1.1.6) (2025-11-06)

### 🐛 Bug Fixes

* rename chrome to chromium ([f14b1cd](https://github.com/amirkabiri/chvm/commit/f14b1cd8f2edd47267dff4138b3785e9ea16db31))

## [1.1.5](https://github.com/amirkabiri/chvm/compare/v1.1.4...v1.1.5) (2025-11-06)

### 🐛 Bug Fixes

* print version command ([cdb5195](https://github.com/amirkabiri/chvm/commit/cdb519550f298b6c736e33a01a49edcb5f4194b5))

## [1.1.4](https://github.com/amirkabiri/chvm/compare/v1.1.3...v1.1.4) (2025-11-06)

### 🐛 Bug Fixes

* better names in github release section ([0baed4a](https://github.com/amirkabiri/chvm/commit/0baed4acf26ff23848471c7a230d3986c90ff1fa))

## [1.1.3](https://github.com/amirkabiri/chvm/compare/v1.1.2...v1.1.3) (2025-11-06)

### ⚡ Performance Improvements

* refactor tsup.config.ts and minify bundle ([0f9678d](https://github.com/amirkabiri/chvm/commit/0f9678d04e3f95e08a6743ed3351475eff291d5c))

## [1.1.2](https://github.com/amirkabiri/chvm/compare/v1.1.1...v1.1.2) (2025-11-06)

### 🐛 Bug Fixes

* add author and repository keys to package.json ([c73be2d](https://github.com/amirkabiri/chvm/commit/c73be2dbb868d5fd2763ab34696b72f44bfcceac))

## [1.1.1](https://github.com/amirkabiri/chvm/compare/v1.1.0...v1.1.1) (2025-11-06)

### 🐛 Bug Fixes

* removing unnecessary fields of package when publishing to npm ([a2cd967](https://github.com/amirkabiri/chvm/commit/a2cd96752b36390da4b621eb657a1906c2b0cd0a))

## [1.1.0](https://github.com/amirkabiri/chvm/compare/v1.0.7...v1.1.0) (2025-11-06)

### ✨ Features

* bundler ([8668251](https://github.com/amirkabiri/chvm/commit/8668251a824968359863d29277fd4e93dd4212dd))

## [1.0.7](https://github.com/amirkabiri/chvm/compare/v1.0.6...v1.0.7) (2025-11-06)

### 📚 Documentation

* update readme ([7366910](https://github.com/amirkabiri/chvm/commit/73669100779b1869d13dc02f30ce79167bb1e40f))

## 1.0.0 (2025-11-06)

### 🐛 Bug Fixes

* release issue ([07f7e3e](https://github.com/amirkabiri/chvm/commit/07f7e3ee9cd218fb857c3182d327a207aa2ee083))
