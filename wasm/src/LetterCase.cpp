#include "StdAfx.h"
#include "WrappedFunctions.h"
#include <zToolsO/Utf8.h>
#include <locale.h>
#include <wctype.h>


// --------------------------------------------------------------------------
// Capital and small letters that have another number of bytes
//
// The engine makes the letters of a text capital or small in the text itself,
// which is UTF-8, when the new letter has as many bytes as the old one. It
// asks for the number with a function that expects the first byte of a letter
// and gives it the whole letter (SO::MakeWideCaseWorker in
// cspro/zToolsO/StringOperations.cpp). For most letters that comes out right in
// the end. For a few it does not, and the text is garbled: "grossmutter" with
// the letter U+00DF for its two s became "GRO?UTTER" with a letter that nobody
// has typed.
//
// Those letters stay as they are. For U+00DF, the only common one, that is what
// CSEntry on Windows does.
//
// The C++ library takes the letters from these two functions of the C library.
// The linker puts the ones below in their place (-Wl,--wrap in CMakeLists.txt).
// --------------------------------------------------------------------------

extern "C"
{
    wint_t __real_towupper_l(wint_t ch, locale_t locale);
    wint_t __wrap_towupper_l(wint_t ch, locale_t locale);

    wint_t __real_towlower_l(wint_t ch, locale_t locale);
    wint_t __wrap_towlower_l(wint_t ch, locale_t locale);
}


namespace
{
    wint_t KeepIfGarbled(const wint_t ch, const wint_t changed_ch)
    {
        if( ch == changed_ch )
            return ch;

        const size_t length = TC::Utf8BytesNeededForWideChar(static_cast<wchar_t>(ch));
        const bool replaced_in_place = ( length == TC::Utf8BytesFromFirstByte(changed_ch) );

        return ( replaced_in_place && length != TC::Utf8BytesNeededForWideChar(static_cast<wchar_t>(changed_ch)) ) ? ch :
                                                                                                                    changed_ch;
    }
}


wint_t __wrap_towupper_l(const wint_t ch, const locale_t locale)
{
    return KeepIfGarbled(ch, __real_towupper_l(ch, locale));
}


wint_t __wrap_towlower_l(const wint_t ch, const locale_t locale)
{
    return KeepIfGarbled(ch, __real_towlower_l(ch, locale));
}


KEEP_WRAPPED(__real_towupper_l)
KEEP_WRAPPED(__real_towlower_l)
