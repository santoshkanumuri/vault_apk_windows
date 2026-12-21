import { useEffect, useState } from "react";
import { InfoButton } from "../../components/InfoButton";
import { useNow } from "../../app/hooks";
import { api } from "../../lib/api";
import { cx } from "../../lib/format";
import { itemDevices, itemDevicesLine, type ItemDevices } from "../../lib/itemDevices";
import { onYourDevicesText as text } from "../../text/on-your-devices";
import "./on-your-devices.css";

/**
 * One quiet line at the end of an item's details: "Changed here 4 min ago · on Pixel 8", or "… · Pixel 8
 * hasn't got it yet" in the info tone, with (i). It reads again every 15 seconds and when the item changes,
 * so it follows sync while the page is open, and shows nothing outside a sync group or when it can't tell
 * (lib/itemDevices.ts).
 */
export function OnYourDevices({ id, updatedAt }: { id: string; updatedAt?: number }) {
  const [result, setResult] = useState<ItemDevices | null>(null);
  const now = useNow(15_000);
  useEffect(() => {
    let live = true;
    // Nothing to follow while the window is hidden; the next tick after it shows reads again.
    if (document.visibilityState === "hidden") return () => { live = false; };
    // A failed read keeps the last line: it is display only, and a flicker would read as a change.
    api.itemDevices(id).then((facts) => {
      if (live) setResult(facts ? itemDevices({ ...facts, members: facts.members.map((member) => ({ ...member, name: member.name || text.unnamed })) }) : null);
    }, () => undefined);
    return () => { live = false; };
  }, [id, updatedAt, now]);
  useEffect(() => setResult(null), [id]);
  if (!result) return null;
  return (
    <p className={cx("detail-meta", "item-devices", result.waiting && "item-devices-waiting")}>
      <span>{itemDevicesLine(result, now)}</span>
      <InfoButton topic={text.infoTitle} title={text.infoTitle}>{text.info.split("\n\n").map((paragraph) => <span key={paragraph}>{paragraph}</span>)}</InfoButton>
    </p>
  );
}
