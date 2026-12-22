on run argv
    set targetId to item 1 of argv as integer
    set verb to item 2 of argv
    set needle to ""
    if (count of argv) > 2 then set needle to item 3 of argv
    tell application "System Events"
        if not UI elements enabled then error "Accessibility unavailable on the clean runner."
        set appProcess to first application process whose unix id is targetId
        set frontmost of appProcess to true
        set frontWindow to front window of appProcess
        if verb is "window" then return "ready"
        if verb is "quit" then
            keystroke "q" using command down
            return "quit"
        end if
        if verb is "choose-path" then
            set panelSeen to false
            repeat with ax in entire contents of frontWindow
                try
                    if ((value of ax as text) contains "Choose local data files or folders for read-only access") then
                        set panelSeen to true
                        exit repeat
                    end if
                end try
                try
                    if (name of ax as text) contains "Choose local data files or folders for read-only access" then
                        set panelSeen to true
                        exit repeat
                    end if
                end try
            end repeat
            if not panelSeen then error "The actual data NSOpenPanel was not visible."
            keystroke "g" using {command down, shift down}
            delay 0.3
            set the clipboard to needle
            keystroke "v" using command down
            delay 0.45
            key code 36
            delay 0.6
            key code 36
            return "native-panel"
        end if
        repeat with ax in entire contents of frontWindow
            set matched to false
            try
                if (name of ax as text) is needle then set matched to true
            end try
            try
                if (description of ax as text) is needle then set matched to true
            end try
            try
                if (role of ax is "AXButton") and ((value of attribute "AXTitle" of ax) as text) is needle then set matched to true
            end try
            if matched then
                if verb is "press" and (role of ax is "AXButton") then
                    perform action "AXPress" of ax
                    return "pressed"
                end if
                if verb is "focus" and (role of ax is "AXTextArea" or role of ax is "AXTextField") then
                    set value of attribute "AXFocused" of ax to true
                    return "focused"
                end if
            end if
        end repeat
        if verb is "paste" then
            set the clipboard to needle
            keystroke "v" using command down
            return "pasted"
        end if
        error "The expected visible control or role was not found."
    end tell
end run
