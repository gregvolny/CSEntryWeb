#include "StdAfx.h"
#include "QuestionTexts.h"
#include "WebLocalFileServer.h"
#include <zAppO/Application.h>
#include <zDictO/DDClass.h>
#include <zFormO/Block.h>
#include <zFormO/FormFile.h>
#include <zCapiO/CapiContent.h>
#include <zCapiO/CapiContentVirtualFileMapping.h>
#include <zCapiO/CapiName.h>
#include <zEntryO/CapiHandler.h>
#include <zEntryO/CoreEntryEngineInterface.h>
#include <zEntryO/CoreEntryPage.h>
#include <zEntryO/CoreEntryPageField.h>
#include <engine/Entdrv.h>


namespace
{
    // The function that reads the text of a form or a level is private. Bindings.cpp explains, at
    // ProcessFieldPostMovement, why it can be named here; if the engine renames it, this no longer compiles.
    struct GetStaticContentTag
    {
        using type = CapiContent (CCapi::*)(const std::string&, CCapi::CapiContentType) const;
        friend type GetMemberFunction(GetStaticContentTag);
    };

    template<typename Tag, typename Tag::type MemberFunction>
    struct MemberFunctionAccessor
    {
        friend typename Tag::type GetMemberFunction(Tag) { return MemberFunction; }
    };

    template struct MemberFunctionAccessor<GetStaticContentTag, &CCapi::GetFormGroupStaticCapiContent>;


    // The texts of the level and of the form that a field is on, one after the other. (These never depend on
    // logic; the names and the conditions are the ones of CCapi::GetFieldAndBlockCombinedCapiContent.)
    CapiContent GetLevelAndFormContent(CRunAplEntry& run_apl, const CDEField& field)
    {
        CapiContent content;

        CEntryDriver& entry_driver = *run_apl.GetEntryDriver();
        const VART* const var_t = assert_cast<const VART*>(&entry_driver.getEngineAreaPtr()->GetSymbolTable().GetAt(field.GetSymbol()));
        const CDEForm* const form = var_t->IsInAForm() ? var_t->GetForm() : nullptr;
        const CDEGroup* const form_group = ( form != nullptr ) ? form->GetGroup() : nullptr;

        if( form_group == nullptr )
            return content;

        const CCapi& capi = run_apl.GetCapi();

        auto append = [&](const CDEFormBase* const form_base)
        {
            const CapiContent static_content = ( capi.*GetMemberFunction(GetStaticContentTag()) )(CapiName::Create(form_base), CCapi::CapiContentType::All);

            content.question_text.MakeModifiable().append(static_content.question_text.GetString());
            content.help_text.MakeModifiable().append(static_content.help_text.GetString());
        };

        // the form file is the one of the form's group: only the items of the tree are numbered
        const std::vector<std::shared_ptr<CDEFormFile>>& form_files = entry_driver.GetApplication()->GetRuntimeFormFiles();
        const int form_file_number = form_group->GetFormFileNumber();
        const int level_index = form->GetLevel();

        if( form_file_number >= 0 && form_file_number < static_cast<int>(form_files.size()) && form_files[form_file_number] != nullptr )
        {
            const CDEFormFile& form_file = *form_files[form_file_number];

            if( level_index >= 0 && level_index < form_file.GetNumLevels() && form_file.GetLevel(level_index) != nullptr )
                append(form_file.GetLevel(level_index));
        }

        append(form_group);

        return content;
    }


    // The text that a page of the engine shows: what is in the body of the page that
    // CapiContentVirtualFileMapping makes. No value means that the page is not made as this code knows it.
    std::optional<std::string> GetTextOfPage(const std::string* const url)
    {
        if( url == nullptr )
            return std::string();

        const std::optional<WebLocalFileServer::Content> page = WebLocalFileServer::GetContent(*url);

        if( !page.has_value() )
            return std::nullopt;

        constexpr std::string_view BodyStart = "</head><body>";
        constexpr std::string_view BodyEnd = "</body></html>";

        const std::string_view page_sv(reinterpret_cast<const char*>(page->content->data()), page->content->size());
        const size_t start_pos = page_sv.find(BodyStart);
        const size_t end_pos = page_sv.rfind(BodyEnd);

        if( start_pos == std::string_view::npos || end_pos == std::string_view::npos || end_pos < start_pos + BodyStart.length() )
            return std::nullopt;

        return std::string(page_sv.substr(start_pos + BodyStart.length(), end_pos - start_pos - BodyStart.length()));
    }


    std::string ToUrl(const std::string* const url)
    {
        return ( url != nullptr ) ? *url : std::string();
    }


    // The pages for texts that come from more than one place. They are kept, with what they were made
    // from, as long as the engine stays where it is: a page that is shown must not get another address.
    struct CombinedPages
    {
        std::vector<std::string> made_from;
        CapiContentVirtualFileMapping pages;
    };

    std::unique_ptr<CombinedPages>& GetLastCombinedPages()
    {
        // (the pointer itself is never destroyed: the file server that the pages belong to could be gone by then)
        static std::unique_ptr<CombinedPages>* const last_combined_pages = new std::unique_ptr<CombinedPages>;
        return *last_combined_pages;
    }
}


QuestionTexts::Urls QuestionTexts::Get(CoreEntryEngineInterface& engine)
{
    CoreEntryPage* const page = engine.GetCurrentEntryPage();
    CRunAplEntry* const run_apl = engine.GetRunAplEntry();

    if( page == nullptr || page->GetField() == nullptr || run_apl == nullptr )
        return Urls();

    const std::vector<CoreEntryPageField>& page_fields = page->GetPageFields();
    const auto& page_field = std::find_if(page_fields.cbegin(), page_fields.cend(),
        [&](const CoreEntryPageField& this_page_field) { return this_page_field.GetField() == page->GetField(); });

    const bool has_page_field = ( page_field != page_fields.cend() );
    const std::string* const field_question_text_url = has_page_field ? page_field->GetQuestionTextUrl() : nullptr;
    const std::string* const field_help_text_url = has_page_field ? page_field->GetHelpTextUrl() : nullptr;

    // what the engine offers itself: the text of the field, or of the block when the field has none
    const Urls single_urls
    {
        ToUrl(( field_question_text_url != nullptr ) ? field_question_text_url : page->GetBlockQuestionTextUrl()),
        ToUrl(( field_help_text_url != nullptr ) ? field_help_text_url : page->GetBlockHelpTextUrl())
    };

    CapiContent content = GetLevelAndFormContent(*run_apl, *page->GetField());

    const bool combines_question_texts = ( !content.question_text->empty() ||
                                           ( field_question_text_url != nullptr && page->GetBlockQuestionTextUrl() != nullptr ) );
    const bool combines_help_texts = ( !content.help_text->empty() ||
                                       ( field_help_text_url != nullptr && page->GetBlockHelpTextUrl() != nullptr ) );

    if( !combines_question_texts && !combines_help_texts )
        return single_urls;

    std::vector<std::string> made_from
    {
        std::to_string(reinterpret_cast<uintptr_t>(page)),
        content.question_text.GetString(), ToUrl(page->GetBlockQuestionTextUrl()), ToUrl(field_question_text_url),
        content.help_text.GetString(),     ToUrl(page->GetBlockHelpTextUrl()),     ToUrl(field_help_text_url)
    };

    std::unique_ptr<CombinedPages>& last_combined_pages = GetLastCombinedPages();

    if( last_combined_pages == nullptr || last_combined_pages->made_from != made_from )
    {
        const std::optional<std::string> block_question_text = GetTextOfPage(page->GetBlockQuestionTextUrl());
        const std::optional<std::string> field_question_text = GetTextOfPage(field_question_text_url);
        const std::optional<std::string> block_help_text = GetTextOfPage(page->GetBlockHelpTextUrl());
        const std::optional<std::string> field_help_text = GetTextOfPage(field_help_text_url);

        if( !block_question_text.has_value() || !field_question_text.has_value() || !block_help_text.has_value() || !field_help_text.has_value() )
            return single_urls;

        content.question_text.MakeModifiable().append(*block_question_text).append(*field_question_text);
        content.help_text.MakeModifiable().append(*block_help_text).append(*field_help_text);

        CEntryDriver& entry_driver = *run_apl->GetEntryDriver();

        last_combined_pages = std::make_unique<CombinedPages>();
        last_combined_pages->made_from = std::move(made_from);
        last_combined_pages->pages.SetCapiContent(std::move(content), *entry_driver.GetApplication(), entry_driver.GetSharedQuestMgr());
    }

    return Urls
    {
        combines_question_texts ? ToUrl(last_combined_pages->pages.GetQuestionTextUrl()) : single_urls.question_text,
        combines_help_texts     ? ToUrl(last_combined_pages->pages.GetHelpTextUrl())     : single_urls.help_text
    };
}


void QuestionTexts::Clear()
{
    GetLastCombinedPages().reset();
}
