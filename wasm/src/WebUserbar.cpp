#include "StdAfx.h"
#include "WebUserbar.h"
#include "HostBridge.h"
#include <zToolsO/NewlineSubstitutor.h>


namespace
{
    // The names that logic has for the commands of CSEntry, or null for a command that does not exist here.
    const char* GetCommandName(const Userbar::ControlAction control_action)
    {
        switch( control_action )
        {
            case Userbar::ControlAction::Next:                return "NextField";
            case Userbar::ControlAction::Previous:            return "PreviousField";
            case Userbar::ControlAction::Advance:             return "AdvanceToEnd";
            case Userbar::ControlAction::Note:                return "EditNote";
            case Userbar::ControlAction::Language:            return "ChangeLanguage";
            case Userbar::ControlAction::Save:                return "PartialSave";
            case Userbar::ControlAction::Help:                return "FieldHelp";
            case Userbar::ControlAction::InsertGroupOcc:      return "InsertGroupOcc";
            case Userbar::ControlAction::InsertGroupOccAfter: return "InsertGroupOccAfter";
            case Userbar::ControlAction::DeleteGroupOcc:      return "DeleteGroupOcc";
            case Userbar::ControlAction::SortGroupOcc:        return "SortGroupOcc";
            case Userbar::ControlAction::EndGroupOcc:         return "EndGroupOcc";
            case Userbar::ControlAction::EndGroup:            return "EndGroup";
            case Userbar::ControlAction::EndLevelOcc:         return "EndLevelOcc";
            case Userbar::ControlAction::EndLevel:            return "EndLevel";
            case Userbar::ControlAction::FullScreen:          return "FullScreen";
            case Userbar::ControlAction::ToggleResponses:     return "ToggleResponses";
            case Userbar::ControlAction::ToggleAllResponses:  return "ToggleAllResponses";

            // the nodes of a level in the list of the cases, and the way from form to form
            default:                                          return nullptr;
        }
    }


    std::string GetColorText(const COLORREF color)
    {
        return FormatText("#%02x%02x%02x", static_cast<int>(GetRValue(color)), static_cast<int>(GetGValue(color)), static_cast<int>(GetBValue(color)));
    }
}


void WebUserbar::Show()
{
    m_status = Status::Shown;
    OnChange();
}


void WebUserbar::Hide()
{
    m_status = Status::Hidden;
    OnChange();
}


void WebUserbar::Clear()
{
    m_color.reset();
    m_items.clear();
    Hide();
}


// While no case is open the userbar is not there: what it does is for the field that is being entered.
void WebUserbar::Pause(const bool pause)
{
    if( m_status == ( pause ? Status::Shown : Status::Paused ) )
    {
        m_status = pause ? Status::Paused : Status::Shown;
        OnChange();
    }
}


std::shared_ptr<const Userbar::Action> WebUserbar::MakeAction(std::optional<Action> action)
{
    if( !action.has_value() )
        return nullptr;

    // (logic then gets 0 for the item, as on the mobile devices)
    if( std::holds_alternative<ControlAction>(*action) && GetCommandName(std::get<ControlAction>(*action)) == nullptr )
        throw FeatureNotImplemented();

    return std::make_shared<const Action>(std::move(*action));
}


int WebUserbar::AddItem(Item item)
{
    item.id = m_items.empty() ? StartingId : ( m_items.back().id + 1 );
    m_items.emplace_back(std::move(item));

    OnChange();

    return m_items.back().id;
}


int WebUserbar::AddButton(std::string text, std::optional<Action> action)
{
    NewlineSubstitutor::MakeNewlineToSpace(text);

    return AddItem(Item { .type = Item::Type::Button, .text = std::move(text), .action = MakeAction(std::move(action)) });
}


int WebUserbar::AddField(std::string text, std::optional<Action> action)
{
    NewlineSubstitutor::MakeNewlineToSpace(text);

    // (blanks only say how wide the field is)
    const size_t length = UTF8_TODO::GetWide(text).length();

    if( SO::IsBlank(text) )
        text.clear();

    return AddItem(Item { .type = Item::Type::Field, .text = std::move(text), .action = MakeAction(std::move(action)), .length = length });
}


int WebUserbar::AddText(std::string text)
{
    NewlineSubstitutor::MakeNewlineToSpace(text);

    return AddItem(Item { .type = Item::Type::Text, .text = std::move(text) });
}


int WebUserbar::AddSpacing(const int spacing)
{
    return AddItem(Item { .type = Item::Type::Spacing, .spacing = std::max(0, spacing) });
}


WebUserbar::Item* WebUserbar::FindItem(const int id)
{
    const auto lookup = std::find_if(m_items.begin(), m_items.end(), [&](const Item& item) { return ( item.id == id ); });

    return ( lookup != m_items.end() ) ? &*lookup : nullptr;
}


std::optional<std::string> WebUserbar::GetFieldText(const int id)
{
    const Item* const item = FindItem(id);

    if( item == nullptr || item->type != Item::Type::Field )
        return std::nullopt;

    return item->text;
}


bool WebUserbar::SetColor(const COLORREF color, const std::optional<int> id)
{
    if( !id.has_value() )
    {
        m_color = color;
    }

    else
    {
        Item* const item = FindItem(*id);

        if( item == nullptr || item->type != Item::Type::Text )
            return false;

        item->color = color;
    }

    OnChange();

    return true;
}


bool WebUserbar::Modify(const int id, std::optional<std::string> text, std::optional<Action> action, const std::optional<int> spacing)
{
    Item* const item = FindItem(id);

    if( item == nullptr )
        return false;

    const bool is_spacing = ( item->type == Item::Type::Spacing );
    const bool can_have_action = ( item->type == Item::Type::Button || item->type == Item::Type::Field );

    // what can be changed is changed, also when something else cannot
    const bool success = !( ( text.has_value() && is_spacing ) || ( action.has_value() && !can_have_action ) || ( spacing.has_value() && !is_spacing ) );

    if( action.has_value() && can_have_action )
        item->action = MakeAction(std::move(action));

    if( text.has_value() && !is_spacing )
        item->text = NewlineSubstitutor::NewlineToSpace(*text);

    if( spacing.has_value() && is_spacing )
        item->spacing = std::max(0, *spacing);

    OnChange();

    return success;
}


bool WebUserbar::Remove(const int id)
{
    if( std::erase_if(m_items, [&](const Item& item) { return ( item.id == id ); }) == 0 )
        return false;

    OnChange();

    return true;
}


std::shared_ptr<UserFunctionArgumentEvaluator> WebUserbar::Activate(const size_t item_index)
{
    if( item_index >= m_items.size() )
        return nullptr;

    const Item& item = m_items[item_index];
    m_lastActivatedItemId = item.id;

    if( item.action == nullptr || !std::holds_alternative<std::unique_ptr<UserFunctionArgumentEvaluator>>(*item.action) )
        return nullptr;

    return std::shared_ptr<UserFunctionArgumentEvaluator>(item.action, std::get<std::unique_ptr<UserFunctionArgumentEvaluator>>(*item.action).get());
}


void WebUserbar::SetFieldText(const size_t item_index, std::string text)
{
    if( item_index < m_items.size() && m_items[item_index].type == Item::Type::Field )
        m_items[item_index].text = std::move(text);
}


void WebUserbar::WriteJson(JsonWriter& json_writer) const
{
    json_writer.BeginObject()
               .Write("shown", m_status == Status::Shown);

    if( m_color.has_value() )
        json_writer.Write("color", GetColorText(*m_color));

    json_writer.BeginArray("items");

    for( size_t i = 0; i < m_items.size(); ++i )
    {
        const Item& item = m_items[i];

        json_writer.BeginObject()
                   .Write("index", static_cast<int>(i))
                   .Write("id", item.id)
                   .Write("type", ( item.type == Item::Type::Button ) ? "button" :
                                  ( item.type == Item::Type::Field )  ? "field" :
                                  ( item.type == Item::Type::Text )   ? "text" :
                                                                        "spacing")
                   .Write("text", item.text)
                   .Write("hasAction", item.action != nullptr);

        if( item.action != nullptr && std::holds_alternative<ControlAction>(*item.action) )
            json_writer.Write("command", GetCommandName(std::get<ControlAction>(*item.action)));

        if( item.type == Item::Type::Field )
            json_writer.Write("length", static_cast<int>(item.length));

        if( item.type == Item::Type::Spacing )
            json_writer.Write("spacing", item.spacing);

        if( item.color.has_value() )
            json_writer.Write("color", GetColorText(*item.color));

        json_writer.EndObject();
    }

    json_writer.EndArray()
               .EndObject();
}


void WebUserbar::OnChange() const
{
    const std::unique_ptr<JsonStringWriter> json_writer = Json::CreateStringWriter(JsonFormattingOptions::Compact);
    WriteJson(*json_writer);

    Host::Notify("userbar", json_writer->GetString());
}
