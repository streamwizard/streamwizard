"use client";

import { Component, type ReactNode } from "react";
import { reportError } from "@repo/sentry";

interface FieldsPanelBoundaryProps {
  /** A new value draws the panel again after it failed. */
  resetKey: number;
  children: ReactNode;
}

/**
 * Keeps a field the panel can't draw from taking the whole editor, and the
 * unsaved code in it, down.
 */
export class FieldsPanelBoundary extends Component<FieldsPanelBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    reportError(error, "widget-editor.fields-panel");
  }

  componentDidUpdate(previous: FieldsPanelBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="w-64 shrink-0 border-l bg-background p-3 text-xs text-muted-foreground">
        Couldn&apos;t show these fields. Check the last change in the Fields tab.
      </p>
    );
  }
}
