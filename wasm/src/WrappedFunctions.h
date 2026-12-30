#pragma once


// --------------------------------------------------------------------------
// KEEP_WRAPPED(<name of the real function>)
//
// The linker says nothing about an option -Wl,--wrap=<function> that names no
// function, or that is missing: the engine then uses its own function, and the
// replacement is left out. A reference to __real_<function> makes the link fail
// in both cases, with the name of the function. This macro is that reference:
// use it once for every function that is replaced.
//
// It belongs at the end of the file. The compiler has to know the classes that
// the function is called with, and a template is only known after its first use:
// before that the reference is one to a function without arguments, and the
// result of the link is no valid WebAssembly.
//
// (WebActionReplacements.cpp explains how a function is replaced.)
// --------------------------------------------------------------------------

#define KEEP_WRAPPED(real_function) \
    namespace { __attribute__((used)) const auto Keep_##real_function = &real_function; }
