export type SignInProof = "password" | "PIN" | "code";

export class NotOpenedError extends Error {
  constructor(
    readonly proof: SignInProof,
    readonly ended: boolean,
  ) {
    super();
  }
}
