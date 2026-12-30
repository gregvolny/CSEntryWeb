#pragma once

#include <zJson/Json.h>
#include <zEngineO/Userbar.h>


// --------------------------------------------------------------------------
// WebUserbar
//
// The userbar of logic (userbar function) can have here what it has in CSEntry
// on Windows (zEngineF/WindowsUserbar.cpp): buttons, fields, texts, spacing and
// colors. The engine's own portable one, that of the mobile devices, only knows
// buttons that run a function of logic, and leaves out the rest without a word.
//
// The host is told what to show. It tells the engine which item the operator
// has used and what was typed in a field, and runs the commands that a button
// can stand for itself: userbar(add button, "Next", do("NextField")).
// --------------------------------------------------------------------------

class WebUserbar : public Userbar
{
public:
    void Show() override;
    void Hide() override;
    void Clear() override;
    void Pause(bool pause) override;

    int AddButton(std::string text, std::optional<Action> action) override;
    int AddField(std::string text, std::optional<Action> action) override;
    int AddText(std::string text) override;
    int AddSpacing(int spacing) override;

    std::optional<std::string> GetFieldText(int id) override;
    std::optional<int> GetLastActivatedItem() const override { return m_lastActivatedItemId; }

    bool SetColor(COLORREF color, std::optional<int> id) override;

    bool Modify(int id, std::optional<std::string> text, std::optional<Action> action, std::optional<int> spacing) override;

    bool Remove(int id) override;

    // Writes what the userbar looks like: { shown, color?, items: [ item, ... ] }. The color is a text ("#ff8000"),
    // and an item is { index, id, type, text, hasAction, command?, length?, spacing?, color? }:
    // - type      "button", "field", "text" or "spacing";
    // - hasAction whether something is run when the button is clicked, or Enter is pressed in the field;
    // - command   what that is when it is no function of logic: the name that logic has for it ("NextField");
    // - length    how many characters the field was made for;
    // - spacing   the number of pixels between two items.
    void WriteJson(JsonWriter& json_writer) const;

    // The operator has used an item. Returns the function of logic that belongs to it, or null. (The function can
    // remove the item; what is returned stays there until it has ended.)
    std::shared_ptr<UserFunctionArgumentEvaluator> Activate(size_t item_index);

    // what the operator has typed in a field
    void SetFieldText(size_t item_index, std::string text);

private:
    struct Item
    {
        enum class Type { Button, Field, Text, Spacing };

        Type type;
        int id;
        std::string text;
        std::shared_ptr<const Action> action;
        size_t length = 0;
        int spacing = 0;
        std::optional<COLORREF> color;
    };

    Item* FindItem(int id);
    int AddItem(Item item);

    static std::shared_ptr<const Action> MakeAction(std::optional<Action> action);

    void OnChange() const;

private:
    enum class Status { Shown, Hidden, Paused };
    Status m_status = Status::Hidden;

    std::optional<COLORREF> m_color;
    std::vector<Item> m_items;
    std::optional<int> m_lastActivatedItemId;
};
