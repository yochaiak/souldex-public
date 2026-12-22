on axValue(elementRef, attributeName)
    tell application "System Events"
        try
            set found to value of attribute attributeName of elementRef
            if found is not missing value then return found as text
        end try
    end tell
    return ""
end axValue

on labelsOf(elementRef)
    set labels to {my axValue(elementRef, "AXTitle"), my axValue(elementRef, "AXDescription"), my axValue(elementRef, "AXHelp")}
    tell application "System Events"
        try
            set nativeName to name of elementRef
            if nativeName is not missing value then set end of labels to nativeName as text
        end try
    end tell
    return labels
end labelsOf

on nativeMatches(elementRef, names)
    repeat with knownLabel in my labelsOf(elementRef)
        repeat with targetLabel in names
            if (contents of knownLabel) is (contents of targetLabel) then return true
        end repeat
    end repeat
    return false
end nativeMatches

on namesFor(labelName)
    if labelName is "Analyze data" then return {"Analyze data", "ניתוח נתונים"}
    if labelName is "Choose files or folders" then return {"Choose files or folders", "בחירת קבצים או תיקיות"}
    if labelName is "Message SOULDEX" then return {"Message SOULDEX", "הודעה ל־SOULDEX"}
    if labelName is "Send message" then return {"Send message", "שליחת הודעה"}
    if labelName is "New chat" then return {"New chat", "שיחה חדשה"}
    if labelName is "Hide sidebar" then return {"Hide sidebar", "הסתרת הסרגל"}
    return {labelName}
end namesFor

on exposedElements(frontWindow)
    tell application "System Events"
        set flat to entire contents of frontWindow
        set roots to {}
        repeat with itemRef in flat
            try
                if (role of itemRef is "AXWebArea") then set end of roots to contents of itemRef
            end try
        end repeat
        repeat with rootRef in roots
            try
                set flat to flat & entire contents of rootRef
            end try
        end repeat
        return flat
    end tell
end exposedElements

on selector(verb, expected, elements)
    set expectedNames to my namesFor(expected)
    tell application "System Events"
        repeat with elementRef in elements
            try
                set roleName to role of elementRef
                if verb is "press" and (roleName is "AXButton" or roleName is "AXPopUpButton") and my nativeMatches(elementRef, expectedNames) then
                    if enabled of elementRef then
                        try
                            perform action "AXPress" of elementRef
                        on error
                            click elementRef
                        end try
                        return "pressed"
                    end if
                end if
                if verb is "focus" and (roleName is "AXTextArea" or roleName is "AXTextField") and my nativeMatches(elementRef, expectedNames) then
                    set value of attribute "AXFocused" of elementRef to true
                    return "focused"
                end if
            end try
        end repeat
    end tell
    error "The expected visible control is missing or unavailable: " & expected
end selector

on inventory(elements)
    set rows to {"Synthetic Desktop AX control inventory"}
    repeat with elementRef in elements
        set foundRole to my axValue(elementRef, "AXRole")
        if foundRole is in {"AXWindow", "AXWebArea", "AXDialog", "AXSheet", "AXTabGroup", "AXButton", "AXPopUpButton", "AXTextArea", "AXTextField"} then
            set labels to my labelsOf(elementRef)
            set end of rows to foundRole & " " & item 1 of labels & " | " & item 2 of labels & " | " & item 3 of labels
        end if
        if (count of rows) is greater than or equal to 100 then exit repeat
    end repeat
    set AppleScript's text item delimiters to linefeed
    return rows as text
end inventory

on run argv
    set targetId to item 1 of argv as integer
    set verb to item 2 of argv
    set needle to ""
    if (count of argv) > 2 then set needle to item 3 of argv
    with timeout of 10 seconds
        tell application "System Events"
            if not UI elements enabled then error "Accessibility unavailable on the clean runner."
            set appProcess to first application process whose unix id is targetId
            if verb is "choose-path" then
                -- Go directly to the file rather than relying on the folder's
                -- search-as-you-type selection, which may retain the first file.
                if not frontmost of appProcess then error "The synthetic picker owner is no longer frontmost."
                key code 5 using {command down, shift down}
                repeat 12 times
                    if exists sheet 1 of front window of appProcess then exit repeat
                    delay 0.2
                end repeat
                if not frontmost of appProcess then error "Focus moved before entering the synthetic path."
                set goField to text field 1 of sheet 1 of front window of appProcess
                set value of attribute "AXFocused" of goField to true
                key code 0 using command down
                key code 9 using command down
                delay 1.0
                if not frontmost of appProcess then error "Focus moved before confirming the synthetic path."
                considering case
                    if (value of goField as text) is not needle then error "The picker did not display the exact synthetic path."
                end considering
                key code 36
                delay 1.0
                if not frontmost of appProcess then error "Focus moved before granting the synthetic source."
                set panel to front window of appProcess
                if exists sheet 1 of panel then error "The picker did not navigate to the synthetic file."
                if exists button "Open" of panel then
                    if not enabled of button "Open" of panel then error "The synthetic file is not selected."
                    perform action "AXPress" of button "Open" of panel
                else
                    key code 36
                end if
                return "acted-on-native-panel"
            end if
            set frontmost of appProcess to true
            if verb is "window" then
                -- Ask this application to expose its full accessibility UI.
                -- This app-scoped standard AX request does not change privacy approvals.
                try
                    set value of attribute "AXEnhancedUserInterface" of appProcess to true
                end try
                set frontWindow to front window of appProcess
                -- Use normal window controls on the isolated desktop only. Keep
                -- both web layout and Accessibility inside the visible viewport.
                try
                    set position of frontWindow to {30, 48}
                    set size of frontWindow to {960, 670}
                end try
                return "ready"
            end if
            if verb is "quit" then
                keystroke "q" using command down
                return "quit"
            end if
            if verb is "paste" then
                keystroke "v" using command down
                return "pasted"
            end if
            set frontWindow to front window of appProcess
            set elements to my exposedElements(frontWindow)
            if verb is "inventory" then return my inventory(elements)
            return my selector(verb, needle, elements)
        end tell
    end timeout
end run
