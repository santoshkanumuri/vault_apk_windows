import { InfoButton, type InfoContent } from "./InfoButton";
import { p2SyncText as p2 } from "../text/p2-sync";
import "../pages/p2-sync.css";

/** Short numbered steps, with the longer explanation behind one (i) button (pairing, authenticator import). */
export function StepList({ steps, info }: { steps: ReadonlyArray<string>; info: InfoContent }) {
  return (
    <div className="p2-steps">
      <ol aria-label={p2.stepsLabel}>{steps.map((step) => <li key={step}>{step}</li>)}</ol>
      <InfoButton topic={info.topic ?? info.title} title={info.title}>{info.text}</InfoButton>
    </div>
  );
}
