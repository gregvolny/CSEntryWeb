# yaml-cpp 0.9.0

The library sources of [yaml-cpp](https://github.com/jbeder/yaml-cpp), release `yaml-cpp-0.9.0`, unchanged.
Its licence (MIT) is in `LICENSE`; `src/contrib/dragonbox.h` names its own at the top.

`wasm/CMakeLists.txt` compiles them and says why the prebuilt library is not used. The headers
(`yaml-cpp/yaml.h` and the others) are not here: the build uses those of the CSPro-DS checkout, which are
the ones that the engine includes.

When CSPro-DS goes to another version of yaml-cpp the build stops and says so. Then replace, from the
release of that version on GitHub:

- `src/*.cpp` and `src/*.h`
- `src/contrib/dragonbox.h`
- `LICENSE`

and change `YAML_CPP_VERSION` in `wasm/CMakeLists.txt`. `test/pen-versions.test.mjs` reads question texts
in the format of CSPro 7.7 and shows whether it works.
