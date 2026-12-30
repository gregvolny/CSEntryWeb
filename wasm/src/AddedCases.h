#pragma once

class CoreEntryEngineInterface;


// --------------------------------------------------------------------------
// Cases that are added one after the other (AddedCases.cpp)
// --------------------------------------------------------------------------

namespace AddedCases
{
    // The engine has loaded an application (null: it has closed it). From now on it goes on with the next case when one has
    // come to its end, if goes_on is true: what the PFF says (AutoAdd).
    void SetApplication(CoreEntryEngineInterface* engine, bool goes_on);

    // how many cases have begun since then, added and modified ones
    int GetNumberOfStartedCases();

    // The operator has done something. (Without that, the engine does not add one case after the other for ever.)
    void BeginCommand();


    // As long as an object of this class exists, no other case follows the one that is open.
    class NoOtherCase
    {
    public:
        NoOtherCase();
        ~NoOtherCase();

        NoOtherCase(const NoOtherCase&) = delete;
        NoOtherCase& operator=(const NoOtherCase&) = delete;

    private:
        bool m_goes_on;
    };
}
