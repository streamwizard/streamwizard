"use client";

import { useState } from "react";
import { signInProblemOf, type SignInProblem } from "@/lib/auth/sign-in-problem";

export interface Refused {
  problem: SignInProblem;
  /** The text is stored in this browser, so it's safe to go and sign in. */
  kept: boolean;
}

/** Remembers that the server refused a save because of the admin's sign-in, until a save gets through. */
export function useSignInProblem() {
  const [refused, setRefused] = useState<Refused | null>(null);

  /** Runs a save. Null when it was refused over the sign-in; any other failure passes through. */
  const watch = async <T extends { error: string | null }>(kept: boolean, save: () => Promise<T>): Promise<T | null> => {
    const refuse = (problem: SignInProblem) => {
      setRefused({ problem, kept });
      return null;
    };
    try {
      const result = await save();
      const problem = signInProblemOf(result.error);
      if (problem) return refuse(problem);
      setRefused(null);
      return result;
    } catch (error) {
      const problem = signInProblemOf(error);
      if (problem) return refuse(problem);
      throw error;
    }
  };

  return { refused, watch, forget: () => setRefused(null) };
}
