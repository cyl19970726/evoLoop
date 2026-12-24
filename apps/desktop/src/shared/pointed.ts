/** One place in a session's working directory, preview or terminal that the person points at while saying something. */
export interface Pointed {
  kind: "preview" | "changes" | "terminal" | "file";
  /** Said on the box and on the message, 60 characters at most: “LoginPage.tsx，第 18–20 行”. */
  label: string;
  /** Exactly where, for the agent: file and lines and which side of a change; address, width and element; which terminal and command. */
  where: string[];
  /** The words selected, as they are there; 4000 characters at most, and it says when it was cut. */
  quote: string;
}
