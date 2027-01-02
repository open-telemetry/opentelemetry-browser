# Changelog

## [0.11.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.11.0...browser-sdk-v0.11.1) (2027-01-02)


### Bug Fixes

* **deps:** update opentelemetry ([#632](https://github.com/open-telemetry/opentelemetry-browser/issues/632)) ([792d699](https://github.com/open-telemetry/opentelemetry-browser/commit/792d699bf0ca29c4af7ff1264d04cdf0f011b193))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.4.0 to ^0.4.1

## [0.11.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.10.0...browser-sdk-v0.11.0) (2026-12-10)


### ⚠ BREAKING CHANGES

* **sdk:** set export URLs per signal and add exportBaseUrl to quickStartBrowserSdk ([#598](https://github.com/open-telemetry/opentelemetry-browser/issues/598))

### Features

* **sdk:** set export URLs per signal and add exportBaseUrl to quickStartBrowserSdk ([#598](https://github.com/open-telemetry/opentelemetry-browser/issues/598)) ([bce768f](https://github.com/open-telemetry/opentelemetry-browser/commit/bce768f05adaa56c02ea6ab240f65cbc7bc82987))


### Bug Fixes

* **deps:** update opentelemetry ([#592](https://github.com/open-telemetry/opentelemetry-browser/issues/592)) ([3ea9689](https://github.com/open-telemetry/opentelemetry-browser/commit/3ea96896b50984284a7c24ea3cd10ec5c3dd2d36))
* **sdk:** do not modify the signal configs passed to startBrowserSdk ([#597](https://github.com/open-telemetry/opentelemetry-browser/issues/597)) ([78d0529](https://github.com/open-telemetry/opentelemetry-browser/commit/78d052992e308478a3c5ab035dd5c5d3131d510e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.3.0 to ^0.4.0

## [0.10.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.9.2...browser-sdk-v0.10.0) (2026-12-04)


### ⚠ BREAKING CHANGES

* **sdk:** support resource detectors ([#555](https://github.com/open-telemetry/opentelemetry-browser/issues/555))

### Features

* **sdk:** support resource detectors ([#555](https://github.com/open-telemetry/opentelemetry-browser/issues/555)) ([4e848b9](https://github.com/open-telemetry/opentelemetry-browser/commit/4e848b97b78f05f80d12c367775dac1461fb5746))

## [0.9.2](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.9.1...browser-sdk-v0.9.2) (2026-12-02)


### Bug Fixes

* **sdk:** keep the registered diag logger ([#566](https://github.com/open-telemetry/opentelemetry-browser/issues/566)) ([c6576bc](https://github.com/open-telemetry/opentelemetry-browser/commit/c6576bc08eae1402d739944e469e9c6d6b6499de))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.2.1 to ^0.3.0

## [0.9.1](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.9.0...browser-sdk-v0.9.1) (2026-11-17)


### Bug Fixes

* **deps:** update opentelemetry ([#525](https://github.com/open-telemetry/opentelemetry-browser/issues/525)) ([37c9b48](https://github.com/open-telemetry/opentelemetry-browser/commit/37c9b488a507c4ea4ac685741ce3f09126d47206))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.2.0 to ^0.2.1

## [0.9.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.8.0...browser-sdk-v0.9.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* **deps:** update opentelemetry to the 3.0/0.300 generation ([#548](https://github.com/open-telemetry/opentelemetry-browser/issues/548))

### Bug Fixes

* **deps:** update opentelemetry to the 3.0/0.300 generation ([#548](https://github.com/open-telemetry/opentelemetry-browser/issues/548)) ([3ccd524](https://github.com/open-telemetry/opentelemetry-browser/commit/3ccd524e8d268b4748930039a07984c450c67b85))
* **sdk:** skip entries that are not instrumentation instances in startBrowserSdk ([#537](https://github.com/open-telemetry/opentelemetry-browser/issues/537)) ([a775af5](https://github.com/open-telemetry/opentelemetry-browser/commit/a775af5aa682126e3ab09ce1bcdb8ee46cc71b17))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.1.0 to ^0.2.0

## [0.8.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.7.0...browser-sdk-v0.8.0) (2026-11-11)


### Features

* **api:** add browser-api package for the instrumentation contract ([#552](https://github.com/open-telemetry/opentelemetry-browser/issues/552)) ([f30c774](https://github.com/open-telemetry/opentelemetry-browser/commit/f30c774df362b30c5ca526cde488e25b9d06d556))


### Bug Fixes

* **deps:** update dependencies ([#557](https://github.com/open-telemetry/opentelemetry-browser/issues/557)) ([ca2c17b](https://github.com/open-telemetry/opentelemetry-browser/commit/ca2c17b8d0af08f57beda5d1624be6ab4ad8a4a6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @opentelemetry/browser-api bumped from ^0.0.0 to ^0.1.0

## [0.7.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.6.0...browser-sdk-v0.7.0) (2026-10-30)


### ⚠ BREAKING CHANGES

* **sdk:** do not set default HTTP exporter ([#532](https://github.com/open-telemetry/opentelemetry-browser/issues/532))
* **instrumentation:** add browser-native InstrumentationBase and migrate instrumentations ([#278](https://github.com/open-telemetry/opentelemetry-browser/issues/278))

### Features

* **sdk:** do not set default HTTP exporter ([#532](https://github.com/open-telemetry/opentelemetry-browser/issues/532)) ([0009cd9](https://github.com/open-telemetry/opentelemetry-browser/commit/0009cd920fc905087ad6e921d69a5891a43ba507))


### Code Refactoring

* **instrumentation:** add browser-native InstrumentationBase and migrate instrumentations ([#278](https://github.com/open-telemetry/opentelemetry-browser/issues/278)) ([89802db](https://github.com/open-telemetry/opentelemetry-browser/commit/89802db94aa734fefc4f488a4281b4ce89d6c08c))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @opentelemetry/browser-instrumentation bumped from ^0.9.0 to ^0.10.0
  * peerDependencies
    * @opentelemetry/browser-instrumentation bumped from ^0.9.0 to ^0.10.0

## [0.6.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.5.0...browser-sdk-v0.6.0) (2026-10-22)


### Features

* **sdk:** move browser detector from opentelemetry-js ([#459](https://github.com/open-telemetry/opentelemetry-browser/issues/459)) ([9133126](https://github.com/open-telemetry/opentelemetry-browser/commit/9133126695d0e0543e7bc5793eca2d3d74e86fb5))


### Bug Fixes

* **sdk:** don't throw from the session store where storage is blocked ([#451](https://github.com/open-telemetry/opentelemetry-browser/issues/451)) ([cbccc49](https://github.com/open-telemetry/opentelemetry-browser/commit/cbccc49acbddd4eff9ff5f73ff1ada237d3d3e88))
* **sdk:** print console export for every level above DEBUG ([#437](https://github.com/open-telemetry/opentelemetry-browser/issues/437)) ([d04c6bf](https://github.com/open-telemetry/opentelemetry-browser/commit/d04c6bf60437597b2cf5dd7f673b745db1d52807))

## [0.5.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.4.0...browser-sdk-v0.5.0) (2026-10-09)


### Features

* **sdk:** add `instrumentations` config option to the SDK ([#415](https://github.com/open-telemetry/opentelemetry-browser/issues/415)) ([c0df3d6](https://github.com/open-telemetry/opentelemetry-browser/commit/c0df3d63b5ed1e8474a50759c5d1138f7fc4a22b))
* **sdk:** validate all export URLs before starting the SDK ([#357](https://github.com/open-telemetry/opentelemetry-browser/issues/357)) ([b27fad9](https://github.com/open-telemetry/opentelemetry-browser/commit/b27fad96e70840cfae01b71fec40661c64f416a3))


### Bug Fixes

* **deps:** update opentelemetry ([#477](https://github.com/open-telemetry/opentelemetry-browser/issues/477)) ([80316d8](https://github.com/open-telemetry/opentelemetry-browser/commit/80316d8e441caaf5e76f5bf0afcb3f3b5bbf79d9))
* **sdk:** parse export URLs without URL.parse ([#447](https://github.com/open-telemetry/opentelemetry-browser/issues/447)) ([517370f](https://github.com/open-telemetry/opentelemetry-browser/commit/517370f91b65c91ab87460e6ded1171a878fa973))
* **sdk:** remove unused and deprecated default sampler helper ([#391](https://github.com/open-telemetry/opentelemetry-browser/issues/391)) ([#464](https://github.com/open-telemetry/opentelemetry-browser/issues/464)) ([2a29b62](https://github.com/open-telemetry/opentelemetry-browser/commit/2a29b62e595129fc51a1ff582dc740ee851269ee))

## [0.4.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.3.0...browser-sdk-v0.4.0) (2026-09-09)


### Features

* **sdk:** populate browser.document.url.full on all spans and log records ([#421](https://github.com/open-telemetry/opentelemetry-browser/issues/421)) ([a2b4cf8](https://github.com/open-telemetry/opentelemetry-browser/commit/a2b4cf8305eec57422045bd0b47aa42eafacffd8))


### Bug Fixes

* **deps:** update opentelemetry ([#419](https://github.com/open-telemetry/opentelemetry-browser/issues/419)) ([d1f765d](https://github.com/open-telemetry/opentelemetry-browser/commit/d1f765d08bbcdd120396ef8a82b3864ec92c82cc))

## [0.3.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.2.0...browser-sdk-v0.3.0) (2026-08-27)


### Features

* **browser-sdk:** wire default context manager and propagators into startTracesSdk ([#393](https://github.com/open-telemetry/opentelemetry-browser/issues/393)) ([063dddd](https://github.com/open-telemetry/opentelemetry-browser/commit/063dddd00fdc64cdfbe0532b55b10278341710d0))

## [0.2.0](https://github.com/open-telemetry/opentelemetry-browser/compare/browser-sdk-v0.1.0...browser-sdk-v0.2.0) (2026-07-29)


### Features

* add e2e test infrastructure with ErrorsInstrumentation example ([#332](https://github.com/open-telemetry/opentelemetry-browser/issues/332)) ([47bf5d6](https://github.com/open-telemetry/opentelemetry-browser/commit/47bf5d6e0379914b1fb2e14dc23cb5a293009759))


### Bug Fixes

* **deps:** update opentelemetry ([#363](https://github.com/open-telemetry/opentelemetry-browser/issues/363)) ([533fcdf](https://github.com/open-telemetry/opentelemetry-browser/commit/533fcdf72db5eed6158b9e2bc42deb2452236d98))
* **sdk:** accept sampler option in traces SDK ([#369](https://github.com/open-telemetry/opentelemetry-browser/issues/369)) ([c729d8c](https://github.com/open-telemetry/opentelemetry-browser/commit/c729d8c11c9bf210981be80df7591fa8521ebee4))

## Changelog

### Features

### Bug Fixes
