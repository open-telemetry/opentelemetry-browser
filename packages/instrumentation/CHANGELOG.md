# Changelog

## [0.16.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.15.0...browser-instrumentation-v0.16.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **errors:** type the hook's error argument as an object with a string message ([#602](https://github.com/open-telemetry/opentelemetry-browser/issues/602))

### Features

* **instrumentation:** add cause to FetchError for body read failures ([#619](https://github.com/open-telemetry/opentelemetry-browser/issues/619)) ([e3f715b](https://github.com/open-telemetry/opentelemetry-browser/commit/e3f715bdba5ebb812ee31448f9c30a649a36cdaa))


### Bug Fixes

* **deps:** update dependencies ([#613](https://github.com/open-telemetry/opentelemetry-browser/issues/613)) ([b3cd357](https://github.com/open-telemetry/opentelemetry-browser/commit/b3cd357bf3a633146c6fcdd768685153f96ac290))
* **deps:** update dependencies ([#626](https://github.com/open-telemetry/opentelemetry-browser/issues/626)) ([673f5d6](https://github.com/open-telemetry/opentelemetry-browser/commit/673f5d6b35b53eead4946b70df3631ff29bd5621))
* **deps:** update opentelemetry ([#632](https://github.com/open-telemetry/opentelemetry-browser/issues/632)) ([792d699](https://github.com/open-telemetry/opentelemetry-browser/commit/792d699bf0ca29c4af7ff1264d04cdf0f011b193))
* **errors:** type the hook's error argument as an object with a string message ([#602](https://github.com/open-telemetry/opentelemetry-browser/issues/602)) ([b76311a](https://github.com/open-telemetry/opentelemetry-browser/commit/b76311a8328a1418777a4884e9f8cb919f2bc0a3))
* **instrumentation:** measure merged `Request` body size when passing `Request` and `init` ([#615](https://github.com/open-telemetry/opentelemetry-browser/issues/615)) ([8c9ff43](https://github.com/open-telemetry/opentelemetry-browser/commit/8c9ff43d30e9ce00637189d147247a2edcbc6329))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.4.0 to ^0.4.1

## [0.15.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.14.0...browser-instrumentation-v0.15.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **instrumentation:** run applyCustomAttributesOnSpan after the fetch span status is set ([#604](https://github.com/open-telemetry/opentelemetry-browser/issues/604))

### Features

* **instrumentation:** name unknown HTTP method spans HTTP and add knownMethods ([#587](https://github.com/open-telemetry/opentelemetry-browser/issues/587)) ([f660260](https://github.com/open-telemetry/opentelemetry-browser/commit/f6602607abf203b9b23e7b132123cad80f2a31f6))


### Bug Fixes

* **instrumentation:** run applyCustomAttributesOnSpan after the fetch span status is set ([#604](https://github.com/open-telemetry/opentelemetry-browser/issues/604)) ([31aa3bc](https://github.com/open-telemetry/opentelemetry-browser/commit/31aa3bcc69fc2016caf5a4736e1da79c105463cf))
* **xhr:** inject trace headers into a Headers carrier before setting them on the request ([#609](https://github.com/open-telemetry/opentelemetry-browser/issues/609)) ([0360f3e](https://github.com/open-telemetry/opentelemetry-browser/commit/0360f3e0f5b193a7d7398db17037758cc736ff09))

## [0.14.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.13.1...browser-instrumentation-v0.14.0) (2026-12-10)


### ⚠ BREAKING CHANGES

* **sdk:** set export URLs per signal and add exportBaseUrl to quickStartBrowserSdk ([#598](https://github.com/open-telemetry/opentelemetry-browser/issues/598))

### Features

* **instrumentation:** share document load context with timing events ([#563](https://github.com/open-telemetry/opentelemetry-browser/issues/563)) ([ab8be1e](https://github.com/open-telemetry/opentelemetry-browser/commit/ab8be1e0e58d79714f9a71f905daa064d0531326))
* **sdk:** set export URLs per signal and add exportBaseUrl to quickStartBrowserSdk ([#598](https://github.com/open-telemetry/opentelemetry-browser/issues/598)) ([bce768f](https://github.com/open-telemetry/opentelemetry-browser/commit/bce768f05adaa56c02ea6ab240f65cbc7bc82987))


### Bug Fixes

* **deps:** update opentelemetry ([#592](https://github.com/open-telemetry/opentelemetry-browser/issues/592)) ([3ea9689](https://github.com/open-telemetry/opentelemetry-browser/commit/3ea96896b50984284a7c24ea3cd10ec5c3dd2d36))
* **errors:** omit non-string exception.type and exception.stacktrace attributes ([#588](https://github.com/open-telemetry/opentelemetry-browser/issues/588)) ([71467a4](https://github.com/open-telemetry/opentelemetry-browser/commit/71467a41380143e108a8a253b00c15fa30b6d724))
* **instrumentation:** keep the span of an XHR that is sent again while in flight ([#603](https://github.com/open-telemetry/opentelemetry-browser/issues/603)) ([128b948](https://github.com/open-telemetry/opentelemetry-browser/commit/128b9483290d16072a9c10308683fb6b1f530840))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.3.0 to ^0.4.0

## [0.13.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.13.0...browser-instrumentation-v0.13.1) (2026-12-04)


### Bug Fixes

* **long-animation-frame:** pass the entry start time as the raw log timestamp ([#583](https://github.com/open-telemetry/opentelemetry-browser/issues/583)) ([f8599f2](https://github.com/open-telemetry/opentelemetry-browser/commit/f8599f2a9a0d24a081b1999db92013260deba84d))

## [0.13.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.12.1...browser-instrumentation-v0.13.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **errors:** normalize non-Error exception values ([#494](https://github.com/open-telemetry/opentelemetry-browser/issues/494))

### Features

* **api:** log init failures from unsupported browser APIs at debug level ([#570](https://github.com/open-telemetry/opentelemetry-browser/issues/570)) ([b8b65dc](https://github.com/open-telemetry/opentelemetry-browser/commit/b8b65dcdd54eaa10dab8716974ec3f976161c304))
* **document-load:** join the server trace from meta tags ([#564](https://github.com/open-telemetry/opentelemetry-browser/issues/564)) ([39467d8](https://github.com/open-telemetry/opentelemetry-browser/commit/39467d8ac4c5ab4e2ec908808dc786f0a8de18f4))
* **instrumentation:** report INP attribution as web-vitals event attributes ([#486](https://github.com/open-telemetry/opentelemetry-browser/issues/486)) ([77f9073](https://github.com/open-telemetry/opentelemetry-browser/commit/77f90736634d25ac4d2bb4c8961fd09caa5c92ca))


### Bug Fixes

* **deps:** update dependencies ([#565](https://github.com/open-telemetry/opentelemetry-browser/issues/565)) ([173fbcc](https://github.com/open-telemetry/opentelemetry-browser/commit/173fbccdd6f23760e859e991df7cae2f3d0662c1))
* **deps:** update dependencies ([#580](https://github.com/open-telemetry/opentelemetry-browser/issues/580)) ([f3c80ee](https://github.com/open-telemetry/opentelemetry-browser/commit/f3c80ee12b180a0aac4e770e7fea18fce97e0a4e))
* **errors:** normalize non-Error exception values ([#494](https://github.com/open-telemetry/opentelemetry-browser/issues/494)) ([7497e35](https://github.com/open-telemetry/opentelemetry-browser/commit/7497e35bd999ad2643135aa18b01341929e0db45))
* **instrumentation:** skip fetch and xhr instrumentation when tracing is suppressed ([#559](https://github.com/open-telemetry/opentelemetry-browser/issues/559)) ([60fbd29](https://github.com/open-telemetry/opentelemetry-browser/commit/60fbd296ea3db6261c823abfd4a6673c971c3c2e))
* **test:** capture the request end bound after span export ([#567](https://github.com/open-telemetry/opentelemetry-browser/issues/567)) ([b9e003f](https://github.com/open-telemetry/opentelemetry-browser/commit/b9e003ff034663d47ed3a2a442c1cc5a5f839d1b))
* **user-action:** capture clicks on SVG targets ([#550](https://github.com/open-telemetry/opentelemetry-browser/issues/550)) ([9273a3a](https://github.com/open-telemetry/opentelemetry-browser/commit/9273a3aaff1dbd49f27de0aa529c937e911f27c1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.2.1 to ^0.3.0

## [0.12.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.12.0...browser-instrumentation-v0.12.1) (2026-11-17)


### Bug Fixes

* **deps:** update opentelemetry ([#525](https://github.com/open-telemetry/opentelemetry-browser/issues/525)) ([37c9b48](https://github.com/open-telemetry/opentelemetry-browser/commit/37c9b488a507c4ea4ac685741ce3f09126d47206))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.2.0 to ^0.2.1

## [0.12.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.11.0...browser-instrumentation-v0.12.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* **deps:** update opentelemetry to the 3.0/0.300 generation ([#548](https://github.com/open-telemetry/opentelemetry-browser/issues/548))

### Features

* **instrumentation:** add document load span ([#504](https://github.com/open-telemetry/opentelemetry-browser/issues/504)) ([b3876e5](https://github.com/open-telemetry/opentelemetry-browser/commit/b3876e540f04ad0139bc7220e17de6e3c5e1f763))
* **instrumentation:** add Long Animation Frames instrumentation ([#429](https://github.com/open-telemetry/opentelemetry-browser/issues/429)) ([d42e5e3](https://github.com/open-telemetry/opentelemetry-browser/commit/d42e5e3978c770cab7c3474784275b92dbed1890))


### Bug Fixes

* **deps:** update opentelemetry to the 3.0/0.300 generation ([#548](https://github.com/open-telemetry/opentelemetry-browser/issues/548)) ([3ccd524](https://github.com/open-telemetry/opentelemetry-browser/commit/3ccd524e8d268b4748930039a07984c450c67b85))
* **instrumentation:** preserve console Error details ([#491](https://github.com/open-telemetry/opentelemetry-browser/issues/491)) ([0db8cba](https://github.com/open-telemetry/opentelemetry-browser/commit/0db8cba97431fb10161536e387b82abbf6baa27a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.1.0 to ^0.2.0

## [0.11.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.10.0...browser-instrumentation-v0.11.0) (2026-11-11)


### Features

* **api:** add browser-api package for the instrumentation contract ([#552](https://github.com/open-telemetry/opentelemetry-browser/issues/552)) ([f30c774](https://github.com/open-telemetry/opentelemetry-browser/commit/f30c774df362b30c5ca526cde488e25b9d06d556))
* **instrumentation:** deprecate applyCustomLogRecordData in favor of LogRecordProcessor ([#440](https://github.com/open-telemetry/opentelemetry-browser/issues/440)) ([#462](https://github.com/open-telemetry/opentelemetry-browser/issues/462)) ([1d12edf](https://github.com/open-telemetry/opentelemetry-browser/commit/1d12edf638e2a4f0d07658a9d670e7f080581b1c))
* **web-vitals:** add reportSoftNavs option ([#512](https://github.com/open-telemetry/opentelemetry-browser/issues/512)) ([ab32488](https://github.com/open-telemetry/opentelemetry-browser/commit/ab32488b21329da384c52b2cf50f1beea37a3b90))


### Bug Fixes

* **deps:** regenerate msw service worker for 3.0.4 ([#560](https://github.com/open-telemetry/opentelemetry-browser/issues/560)) ([14a7ccc](https://github.com/open-telemetry/opentelemetry-browser/commit/14a7ccca7df1e71797ea3edca48ebebc8b673b65))
* **deps:** update dependencies ([#557](https://github.com/open-telemetry/opentelemetry-browser/issues/557)) ([ca2c17b](https://github.com/open-telemetry/opentelemetry-browser/commit/ca2c17b8d0af08f57beda5d1624be6ab4ad8a4a6))
* **instrumentation:** use entry start time for timing events ([#540](https://github.com/open-telemetry/opentelemetry-browser/issues/540)) ([f840e4d](https://github.com/open-telemetry/opentelemetry-browser/commit/f840e4db448837a6ab0c95fc251cd4e9b0f2a6f6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.0.0 to ^0.1.0

## [0.10.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.9.0...browser-instrumentation-v0.10.0) (2026-10-30)


### ⚠ BREAKING CHANGES

* **instrumentation:** add browser-native InstrumentationBase and migrate instrumentations ([#278](https://github.com/open-telemetry/opentelemetry-browser/issues/278))

### Features

* add element timing instrumentation ([#396](https://github.com/open-telemetry/opentelemetry-browser/issues/396)) ([d1a3b7b](https://github.com/open-telemetry/opentelemetry-browser/commit/d1a3b7bd65831473ee9d314437252a02144df6c4))
* **instrumentation:** align fetch and XHR hooks ([#515](https://github.com/open-telemetry/opentelemetry-browser/issues/515)) ([3e9bbb8](https://github.com/open-telemetry/opentelemetry-browser/commit/3e9bbb8824b888a8223491e37e5668e2b4d04f7b))


### Bug Fixes

* **element-timing:** ignore observer entries delivered after disable ([#533](https://github.com/open-telemetry/opentelemetry-browser/issues/533)) ([acf372d](https://github.com/open-telemetry/opentelemetry-browser/commit/acf372dfb9f65a26a045af02e138334b22b7cbc9))
* **instrumentation:** skip the propagator when trace header propagation is skipped ([#500](https://github.com/open-telemetry/opentelemetry-browser/issues/500)) ([3e231e1](https://github.com/open-telemetry/opentelemetry-browser/commit/3e231e1da7930fa23a1ada15ab274277122b0f48))
* **resource-timing:** remove refs to window in idle shim ([#536](https://github.com/open-telemetry/opentelemetry-browser/issues/536)) ([df1fd53](https://github.com/open-telemetry/opentelemetry-browser/commit/df1fd530682ee8c2f512778451533e1cca11cac0))


### Code Refactoring

* **instrumentation:** add browser-native InstrumentationBase and migrate instrumentations ([#278](https://github.com/open-telemetry/opentelemetry-browser/issues/278)) ([89802db](https://github.com/open-telemetry/opentelemetry-browser/commit/89802db94aa734fefc4f488a4281b4ce89d6c08c))

## [0.9.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.8.2...browser-instrumentation-v0.9.0) (2026-10-22)


### Features

* **web-vitals:** add reportAllChanges option ([#450](https://github.com/open-telemetry/opentelemetry-browser/issues/450)) ([65d996c](https://github.com/open-telemetry/opentelemetry-browser/commit/65d996ca7560eed04bc23e34f5dce912131d6488))


### Bug Fixes

* **deps:** update dependencies ([#480](https://github.com/open-telemetry/opentelemetry-browser/issues/480)) ([2d99baf](https://github.com/open-telemetry/opentelemetry-browser/commit/2d99baf0665cca1b15b2f8a665469bbcefd5b27e))
* **resource-timing:** process entries when the idle callback times out ([#453](https://github.com/open-telemetry/opentelemetry-browser/issues/453)) ([af2bb1e](https://github.com/open-telemetry/opentelemetry-browser/commit/af2bb1eee3209dd1a38076983ce5b3b06fb49331))
* **user-action:** capture middle clicks and right context menus ([#448](https://github.com/open-telemetry/opentelemetry-browser/issues/448)) ([0c80b34](https://github.com/open-telemetry/opentelemetry-browser/commit/0c80b343742e43d3c0b8ed59f9eecf67b00a0c84))

## [0.8.2](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.8.1...browser-instrumentation-v0.8.2) (2026-10-09)


### Bug Fixes

* **deps:** update dependencies ([#435](https://github.com/open-telemetry/opentelemetry-browser/issues/435)) ([c00ee83](https://github.com/open-telemetry/opentelemetry-browser/commit/c00ee83ff8eb7e4e99655fa87893190ac02a8571))
* **deps:** update dependencies ([#455](https://github.com/open-telemetry/opentelemetry-browser/issues/455)) ([89fddf7](https://github.com/open-telemetry/opentelemetry-browser/commit/89fddf771cb5456cfa5ef21bc2a6fa8c7df53a75))
* **deps:** update opentelemetry ([#477](https://github.com/open-telemetry/opentelemetry-browser/issues/477)) ([80316d8](https://github.com/open-telemetry/opentelemetry-browser/commit/80316d8e441caaf5e76f5bf0afcb3f3b5bbf79d9))
* **fetch:** don't write trace headers onto the caller's init ([#452](https://github.com/open-telemetry/opentelemetry-browser/issues/452)) ([9a5bc49](https://github.com/open-telemetry/opentelemetry-browser/commit/9a5bc498a45db745f3fb7719da55beabc1307230))
* **test:** regenerate MSW workers before tests run ([#456](https://github.com/open-telemetry/opentelemetry-browser/issues/456)) ([a8da9e9](https://github.com/open-telemetry/opentelemetry-browser/commit/a8da9e97d8390390ce1e89e77f5d54190d5ae2f7))
* **user-action:** count every sibling in the css selector's nth-child ([#467](https://github.com/open-telemetry/opentelemetry-browser/issues/467)) ([de85226](https://github.com/open-telemetry/opentelemetry-browser/commit/de85226c2ef8c280d1098c1d351a18aceb616f50))

## [0.8.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.8.0...browser-instrumentation-v0.8.1) (2026-09-09)


### Bug Fixes

* **deps:** update dependencies ([#411](https://github.com/open-telemetry/opentelemetry-browser/issues/411)) ([97b2333](https://github.com/open-telemetry/opentelemetry-browser/commit/97b2333712576854e999f2b3c7fd284fc60f6986))
* **deps:** update opentelemetry ([#419](https://github.com/open-telemetry/opentelemetry-browser/issues/419)) ([d1f765d](https://github.com/open-telemetry/opentelemetry-browser/commit/d1f765d08bbcdd120396ef8a82b3864ec92c82cc))

## [0.8.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.7.0...browser-instrumentation-v0.8.0) (2026-08-27)


### Features

* add e2e tests for fetch instrumentation ([#392](https://github.com/open-telemetry/opentelemetry-browser/issues/392)) ([0ccb6df](https://github.com/open-telemetry/opentelemetry-browser/commit/0ccb6df0eeaadbe17353dd33d42a0f6bcb783c26))
* **browser-instrumentation:** add fetch instrumentation ([#281](https://github.com/open-telemetry/opentelemetry-browser/issues/281)) ([7bba31f](https://github.com/open-telemetry/opentelemetry-browser/commit/7bba31fe3ab5ddc516a5e3e27030e9e0c3c9de7a))
* **browser-instrumentation:** add XHR instrumentation ([#367](https://github.com/open-telemetry/opentelemetry-browser/issues/367)) ([aee02e4](https://github.com/open-telemetry/opentelemetry-browser/commit/aee02e45ce7e1b87dba8c9145d971dde0816643c))


### Bug Fixes

* **browser-instrumentation:** add max capacity to context registry ([#368](https://github.com/open-telemetry/opentelemetry-browser/issues/368)) ([ca9559a](https://github.com/open-telemetry/opentelemetry-browser/commit/ca9559a81662ce88d412d0fd9a40cd4f28bb4d7b))
* **deps:** update dependencies ([#355](https://github.com/open-telemetry/opentelemetry-browser/issues/355)) ([a3f4018](https://github.com/open-telemetry/opentelemetry-browser/commit/a3f401856975844e47b563893f2fe7d76a933db4))
* **deps:** update dependencies ([#383](https://github.com/open-telemetry/opentelemetry-browser/issues/383)) ([743c6c0](https://github.com/open-telemetry/opentelemetry-browser/commit/743c6c092cfd43561dcd0004f929b4b26e9c4ec9))
* **deps:** update dependencies ([#406](https://github.com/open-telemetry/opentelemetry-browser/issues/406)) ([a324f0b](https://github.com/open-telemetry/opentelemetry-browser/commit/a324f0b75bb90b660df7f5b01aaf63d26f324055))

## [0.7.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.6.0...browser-instrumentation-v0.7.0) (2026-07-29)


### Features

* **user-action:** add callback function to create custom attributes in user action logs ([#358](https://github.com/open-telemetry/opentelemetry-browser/issues/358)) ([c0bcfb9](https://github.com/open-telemetry/opentelemetry-browser/commit/c0bcfb98be8f1e98efed46b739008600bc436403))


### Bug Fixes

* **deps:** update opentelemetry ([#363](https://github.com/open-telemetry/opentelemetry-browser/issues/363)) ([533fcdf](https://github.com/open-telemetry/opentelemetry-browser/commit/533fcdf72db5eed6158b9e2bc42deb2452236d98))

## [0.6.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.5.2...browser-instrumentation-v0.6.0) (2026-07-13)


### Features

* add NetworkContextManager proposal for cross-instrumentation OTel context sharing ([#329](https://github.com/open-telemetry/opentelemetry-browser/issues/329)) ([4adcc9a](https://github.com/open-telemetry/opentelemetry-browser/commit/4adcc9ab2e6b3a164c04f70b702ef574004908ac))


### Bug Fixes

* **deps:** update dependencies ([#294](https://github.com/open-telemetry/opentelemetry-browser/issues/294)) ([f5c9711](https://github.com/open-telemetry/opentelemetry-browser/commit/f5c97112f3ff76b1c2790ec679e793ece805caee))
* **deps:** update dependency @opentelemetry/semantic-conventions to ^1.43.0 ([#350](https://github.com/open-telemetry/opentelemetry-browser/issues/350)) ([6c5650d](https://github.com/open-telemetry/opentelemetry-browser/commit/6c5650d62f5cc03e25b89a644cdc11c909576c6a))
* **deps:** update opentelemetry ([#318](https://github.com/open-telemetry/opentelemetry-browser/issues/318)) ([89b8e27](https://github.com/open-telemetry/opentelemetry-browser/commit/89b8e271bf00669cc3d94ed2895a870516034b78))
* **deps:** update opentelemetry ([#338](https://github.com/open-telemetry/opentelemetry-browser/issues/338)) ([bc54414](https://github.com/open-telemetry/opentelemetry-browser/commit/bc54414f6278e41c32d68bd72109643f75ff2878))
* **errors:** contain throwing LogRecordProcessor to prevent error-event loop ([#303](https://github.com/open-telemetry/opentelemetry-browser/issues/303)) ([06275ee](https://github.com/open-telemetry/opentelemetry-browser/commit/06275ee58b7fa4a4367b964b9ef9fa443f4d2d51))
* **errors:** emit ErrorEvent.message when the error object is null ([#301](https://github.com/open-telemetry/opentelemetry-browser/issues/301)) ([771b77d](https://github.com/open-telemetry/opentelemetry-browser/commit/771b77d30181022aa21b203001e7292efff7abe9))


### Performance Improvements

* **instrumentation:** declare package side-effect free for tree-shaking ([#316](https://github.com/open-telemetry/opentelemetry-browser/issues/316)) ([942bce1](https://github.com/open-telemetry/opentelemetry-browser/commit/942bce19f038b3f996a070a7eb03cf2b328299bf))

## [0.5.2](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.5.1...browser-instrumentation-v0.5.2) (2026-05-18)


### Bug Fixes

* **deps:** update opentelemetry ([#279](https://github.com/open-telemetry/opentelemetry-browser/issues/279)) ([e17a715](https://github.com/open-telemetry/opentelemetry-browser/commit/e17a715e5048f65476ec6dd839b95818519233cf))

## [0.5.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.5.0...browser-instrumentation-v0.5.1) (2026-05-12)


### Bug Fixes

* **deps:** update dependency @opentelemetry/core to ^2.7.1 ([#276](https://github.com/open-telemetry/opentelemetry-browser/issues/276)) ([0cd11cc](https://github.com/open-telemetry/opentelemetry-browser/commit/0cd11ccad08b39b11368e5be2f84145ad4d95313))
* **resource-timing:** prevent feedback loop by adding ignoreUrls ([#248](https://github.com/open-telemetry/opentelemetry-browser/issues/248)) ([3265cd9](https://github.com/open-telemetry/opentelemetry-browser/commit/3265cd906fe27cc99afaf58fab55404ac6ec844e))

## [0.5.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.4.0...browser-instrumentation-v0.5.0) (2026-05-07)


### Features

* **instrumentation:** port instrumentation-web-exception into consolidated package ([#267](https://github.com/open-telemetry/opentelemetry-browser/issues/267)) ([c1ceee5](https://github.com/open-telemetry/opentelemetry-browser/commit/c1ceee5b44c77197d499ee7d4569e2d3e13a7551))


### Bug Fixes

* **deps:** update opentelemetry to ^0.217.0 ([#271](https://github.com/open-telemetry/opentelemetry-browser/issues/271)) ([0297b51](https://github.com/open-telemetry/opentelemetry-browser/commit/0297b51f2bdebc11aac9cbe1c34f9006a32985cf))

## [0.4.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.3.0...browser-instrumentation-v0.4.0) (2026-04-30)


### Features

* add `@opentelemetry/instrumentation-console` package for capturing console calls as OpenTelemetry logs ([#98](https://github.com/open-telemetry/opentelemetry-browser/issues/98)) ([aa4e658](https://github.com/open-telemetry/opentelemetry-browser/commit/aa4e658f3674ad71bae639b1d07785434e96a1dc))
* **instrumentation:** port browser-navigation into consolidated package ([#242](https://github.com/open-telemetry/opentelemetry-browser/issues/242)) ([778faa3](https://github.com/open-telemetry/opentelemetry-browser/commit/778faa3f5a71790e3c3efda7f0dfe28043d47ed6))


### Bug Fixes

* **deps:** update opentelemetry ([#256](https://github.com/open-telemetry/opentelemetry-browser/issues/256)) ([3fe3cb0](https://github.com/open-telemetry/opentelemetry-browser/commit/3fe3cb01136deb5f4ddda1f0a3119b7c8e409e73))
* **deps:** update opentelemetry ([#257](https://github.com/open-telemetry/opentelemetry-browser/issues/257)) ([0a64327](https://github.com/open-telemetry/opentelemetry-browser/commit/0a643273488e05a94b424bf9917a89f29fdc3476))

## [0.3.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.2.0...browser-instrumentation-v0.3.0) (2026-04-24)


### Features

* resource timing instrumentation ([#162](https://github.com/open-telemetry/opentelemetry-browser/issues/162)) ([f7625ca](https://github.com/open-telemetry/opentelemetry-browser/commit/f7625ca3298058a49a4ded17059ea9abf9461b2f))
* update navigation timing semconv to browser.navigation_timing namespace ([#241](https://github.com/open-telemetry/opentelemetry-browser/issues/241)) ([b591510](https://github.com/open-telemetry/opentelemetry-browser/commit/b591510d17011483ad79a4f3cc3aff3776d40c63))
* update resource timing semconv to browser.resource_timing namespace ([#240](https://github.com/open-telemetry/opentelemetry-browser/issues/240)) ([fbb2b39](https://github.com/open-telemetry/opentelemetry-browser/commit/fbb2b39ddcf499c7cef5713d5979a89285c5f08e))


### Bug Fixes

* **deps:** update dependencies ([#220](https://github.com/open-telemetry/opentelemetry-browser/issues/220)) ([3901cce](https://github.com/open-telemetry/opentelemetry-browser/commit/3901ccee84074450409d0c9c3d87ff8f798f839b))
* **deps:** update opentelemetry to ^0.214.0 ([#222](https://github.com/open-telemetry/opentelemetry-browser/issues/222)) ([cf8e37e](https://github.com/open-telemetry/opentelemetry-browser/commit/cf8e37ee2a5431a01206014400b36c1fa3874f24))
* **deps:** update opentelemetry to ^0.215.0 ([#236](https://github.com/open-telemetry/opentelemetry-browser/issues/236)) ([d1ebff6](https://github.com/open-telemetry/opentelemetry-browser/commit/d1ebff6a1198741d3d007bc4a983813f7a9ebd4a))

## [0.2.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-instrumentation-v0.1.0...browser-instrumentation-v0.2.0) (2026-03-19)


### Features

* **navigation-timing:** emit partial entry when retries exhaust instead of silently dropping ([#206](https://github.com/open-telemetry/opentelemetry-browser/issues/206)) ([ba644ce](https://github.com/open-telemetry/opentelemetry-browser/commit/ba644ce64524a57430738932fb1a4afefdd41b99))


### Bug Fixes

* **instrumentation/navigation-timing:** use declare with class fields to fix not emitting ([#205](https://github.com/open-telemetry/opentelemetry-browser/issues/205)) ([bcae36b](https://github.com/open-telemetry/opentelemetry-browser/commit/bcae36b7e644476b33678e78dd1d6a08b060167b))
* **instrumentation:** export config types from navigation-timing and user-action ([#199](https://github.com/open-telemetry/opentelemetry-browser/issues/199)) ([2aae5c2](https://github.com/open-telemetry/opentelemetry-browser/commit/2aae5c265eb720146fb4c0a7e8f69484b60a5c7d))
* use dynamic version from package.json in instrumentations ([#194](https://github.com/open-telemetry/opentelemetry-browser/issues/194)) ([4edcb62](https://github.com/open-telemetry/opentelemetry-browser/commit/4edcb62c876cb0c5940957da1e91bd5767631afb))
