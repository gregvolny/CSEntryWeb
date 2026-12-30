#pragma once

class CoreEntryEngineInterface;


// --------------------------------------------------------------------------
// QuestionTexts
//
// What is shown above the form while a field is entered. An application can
// have a text for the level, for the form, for the block and for the field.
// CSEntry on Windows shows all that there are, one below the other, and so it
// does with the help texts (CCapi::GetFieldAndBlockCombinedCapiContent in
// cspro/zEntryO/CapiHandler.cpp). What the engine offers without that window
// is less: one page with the text of the field, another one with the text of
// the block, and nothing for the level and the form.
// --------------------------------------------------------------------------

namespace QuestionTexts
{
    // the addresses of two pages of the local file server; an address is empty when there is no text
    struct Urls
    {
        std::string question_text;
        std::string help_text;
    };

    // The pages for the field that is being entered. No logic is run for them: the engine evaluated the texts
    // when it came to the field. The addresses are the same until the engine goes on.
    Urls Get(CoreEntryEngineInterface& engine);

    // Lets go of the pages, when the application that they belong to is closed.
    void Clear();
}
