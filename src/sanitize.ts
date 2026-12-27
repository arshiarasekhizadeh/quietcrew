const ESCAPE_SEQUENCE = /(?:\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[PX^_][^\u001B]*\u001B\\|\u001B\[[0-?]*[ -/]*[@-~]|\u001B[@-_])/g;
const UNSAFE_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Remove terminal control, escape and bidirectional override characters. */
export function sanitizeText(value: string): string {
  return value.replace(ESCAPE_SEQUENCE, "").replace(UNSAFE_CHARACTERS, "");
}

export function sanitizeLines(value: string): string[] {
  return sanitizeText(value).split("\n");
}
