"use client";

import { RotateCcw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/** Asks first: everything in the message goes. */
export const ResetButton = ({ disabled, onReset }: { disabled: boolean; onReset: () => void }) => (
  <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button size="sm" variant="ghost" className="h-11 md:h-8" disabled={disabled}>
        <RotateCcw />
        Reset to default
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Reset to the default message?</AlertDialogTitle>
        <AlertDialogDescription>
          Everything in it is replaced with the one you started from. What is already in Discord stays until you publish.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep my message</AlertDialogCancel>
        <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
