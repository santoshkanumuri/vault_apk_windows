import { Flame } from "lucide-react";
import { mostUsedText } from "../text/most-used";
import "./MostUsedMark.css";

/**
 * The "Most used" flame after a login's title (src/app/mostUsed.ts). `labelled` names it for a screen
 * reader; a row that says "Most used" in its own label passes false.
 */
export function MostUsedMark({ labelled = true }: { labelled?: boolean }) {
  return (
    <span className="most-used-mark" title={mostUsedText.hint}>
      {labelled ? <Flame role="img" aria-label={mostUsedText.mostUsed} /> : <Flame aria-hidden="true" />}
    </span>
  );
}
