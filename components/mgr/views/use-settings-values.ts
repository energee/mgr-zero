// components/mgr/views/use-settings-values.ts — the text state behind a
// Settings form that saves with a button.
import { useState } from "react";
import { refreshSettingsValues } from "@/lib/mgr/settings-view";

/** The form's values and a setter for one field. When the server sends new `initial` values, fields the person
 *  has edited keep their text and the rest take the new value. */
export function useSettingsValues<T extends Record<string, string>>(initial: T) {
  const [values, setValues] = useState(initial);
  const [source, setSource] = useState(initial);
  if (Object.keys(initial).some(key => initial[key] !== source[key])) {
    setValues(refreshSettingsValues(source, values, initial));
    setSource(initial);
  }
  const change = (key: keyof T, value: string) => setValues(current => ({ ...current, [key]: value }));
  return [values, change] as const;
}
