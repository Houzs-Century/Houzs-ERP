import type { ComponentType } from "react";

export interface EndedSession {
  typed: boolean;
  crew: boolean;
  email: string;
  onForgot: () => void;
  onOther: () => void;
}

export type SignInScreen = ComponentType<{ cover?: EndedSession }>;
