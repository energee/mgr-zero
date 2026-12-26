# Work filter tabs: screen-reader check (#2211)

Status: the Safari + VoiceOver run has not been done. It is open as gate V1 in
`docs/operations/pilot-gate-status.md`.

Check whether a VoiceOver user can identify the selected filter and read its
results. The result panel is named by the selected tab, but it is **not** a Tab
stop, because its rows have their own actions. Do not add one to satisfy this
check. Focus on a link inside the panel and VoiceOver reading the panel are
different observations.

## Setup

1. Run `bun run dev` and sign in to `/work` in Safari on macOS. Use a staff
   account with a populated filter and a filter with no matches. For example,
   use an order awaiting confirmation and no batches needing attention.
   Note the order number and the name of the empty filter.
2. In Safari's Advanced settings, enable Tab to highlight each item on a
   webpage. Turn on VoiceOver (Command+F5). Turn off arrow-key Quick Nav so
   plain arrow keys go to the tabs. **VO** means Control+Option.
3. Tab to **Filter work** under **Queue**, not the **Work destinations** links
   above it. **About Queue**, the ⓘ beside that heading, is the Tab stop just
   before it. The browser may remember a previous selection. Use Left or Right
   Arrow to select the populated filter.

## Check both filters

Repeat these steps with the populated filter and then the empty filter.
Record keyboard focus and the words you hear separately.

1. **Selection.** Check which tab has focus and whether VoiceOver identifies
   its name and selected state. The available filters depend on the staff role.
2. **Keyboard.** Press Tab once. With rows, expect the first available control
   inside the results, such as an order number or a row action. With only
   text, Tab moves past the results. If the empty state offers **New order**,
   that link can take focus. Press Shift+Tab from the first stop to return to
   the selected tab. Do not require a panel announcement on Tab.
3. **Reading.** From the selected tab, use VO+Right Arrow through the remaining
   tabs into the results. If interacting with the tab group, leave it with
   VO+Shift+Up Arrow first. Use VO+Shift+Down Arrow to enter a group or table
   when needed. Check that the results belong to the selected filter and that
   rows from other filters are absent.
4. **Empty result.** Use the same reading navigation even when Tab skipped
   the panel. Confirm you can read the message, for example **No tasks for
   batches in your queue**. Record the actual wording, not just whether a
   control received focus.

## Record

Record the date, revision (`git rev-parse --short HEAD`), macOS and Safari
versions, VoiceOver settings, filter names, Tab and Shift+Tab targets, and
what VoiceOver announced for each selection and result.

**2026-12-19 · `9ceed2d3f` · macOS 27.2.1 · Chrome 159 (headless).**
Keyboard and accessibility tree only. Tab went from the selected filter to the
first control in its results, skipped the panel when it held only text, and
Shift+Tab returned to the selected filter. A named panel in the accessibility
tree does not establish what was spoken.

Comment the manual result on the release issue,
[#311](https://github.com/energee/mgr-zero/issues/311). If the selection or results
cannot be discovered, include the steps, focus targets and exact announcements.
[#2211](https://github.com/energee/mgr-zero/issues/2211) and
[#727](https://github.com/energee/mgr-zero/issues/727), which first tracked this, are closed.
