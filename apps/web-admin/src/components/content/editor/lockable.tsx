"use client";

import { createContext, useContext, type ComponentProps } from "react";
import * as ui from "@repo/ui";

// The controls that change a post. Inside a locked part of the page they
// change nothing. Text fields become read-only instead of disabled, so what is
// in them can still be selected and copied. Controls that only show something,
// like tabs and the outline, come from @repo/ui and go on working.

const Locked = createContext(false);

export const useLocked = () => useContext(Locked);

export function Lockable({ locked, ...props }: ComponentProps<"div"> & { locked: boolean }) {
  return (
    <Locked.Provider value={locked}>
      <div {...props} />
    </Locked.Provider>
  );
}

export function Input(props: ComponentProps<typeof ui.Input>) {
  const locked = useLocked();
  return <ui.Input {...props} readOnly={locked || props.readOnly} />;
}

export function Textarea(props: ComponentProps<typeof ui.Textarea>) {
  const locked = useLocked();
  return <ui.Textarea {...props} readOnly={locked || props.readOnly} />;
}

export function NativeSelect(props: ComponentProps<typeof ui.NativeSelect>) {
  const locked = useLocked();
  return <ui.NativeSelect {...props} disabled={locked || props.disabled} />;
}

export function Checkbox(props: ComponentProps<typeof ui.Checkbox>) {
  const locked = useLocked();
  return <ui.Checkbox {...props} disabled={locked || props.disabled} />;
}

export function Switch(props: ComponentProps<typeof ui.Switch>) {
  const locked = useLocked();
  return <ui.Switch {...props} disabled={locked || props.disabled} />;
}

/** For a button that changes the post. One that only opens or shows something is a plain Button. */
export function EditButton(props: ComponentProps<typeof ui.Button>) {
  const locked = useLocked();
  return <ui.Button {...props} disabled={locked || props.disabled} />;
}
