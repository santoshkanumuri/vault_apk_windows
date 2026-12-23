// The managing phone is lost: every line that says only it can change something also says where the way on is.
import assert from "node:assert/strict";
import test from "node:test";
import { codeText, strings, vaultSyncScheduleText } from "../strings.ts";
import { driveAccountText } from "../text/drive-account.ts";
import { forgotPasswordText } from "../text/forgot-password.ts";
import { lostText } from "../text/lost.ts";
import { recoveryKitHelp, recoveryKitText } from "../text/recovery-kit.ts";
import { waysBackInText } from "../text/ways-back-in.ts";
import { managerLabel, managerLabelStart } from "./deviceList.ts";
import { helpTopics } from "./help.ts";

const answer = (question) => helpTopics.find((topic) => topic.question === question).answer;

test("a line that sends the person to the managing phone says what to do when it is lost", () => {
  for (const line of [
    forgotPasswordText.pairedAfterUnlock("Pixel 8"), waysBackInText.managingCan("Pixel 8"), waysBackInText.managingCanUnnamed,
    driveAccountText.changeOnManager("a@example.com", "Pixel 8"), driveAccountText.changeOnTheManager("a@example.com"),
    `${vaultSyncScheduleText.managedElsewhere("Pixel 8")} ${lostText.onThisPage}`,
    recoveryKitText.openedPaired, recoveryKitText.printHow, recoveryKitHelp.forgotAnswer,
    answer("I forgot my master password. What now?"), answer("Why can't this PC add or remove devices?"),
  ]) assert.match(line, /If you lost (it|that phone|the managing phone)/, line);
});

test("leaving is offered to a person with only this PC, and nothing warns about copies any more", () => {
  const lost = answer("I lost or reset my phone. What now?");
  assert.match(lost, /this PC alone: choose Leave the group instead\. Every item stays, and you change this PC's master password and Google account here/);
  assert.match(lost, /If you find the old phone again/);
  for (const text of [lostText.onlyThisPcBody, lostText.markedOnlyPc]) assert.match(text, /[Ll]eave the group\. This PC keeps every item and lock, and you change its lock code, master password and Google account here/);
  assert.match(strings.everythingStaysHereAsASeparate, /with no duplicates\.$/);
  const everything = JSON.stringify([helpTopics, strings, codeText]);
  assert.doesNotMatch(everything, /added as new copies|don't leave the group/);
});

test("a phone without a name still reads as a sentence", () => {
  assert.equal(managerLabel("Managing device"), "your managing phone");
  assert.equal(managerLabelStart("Managing device"), "Your managing phone");
  assert.equal(managerLabelStart("jamie's phone"), "jamie's phone");
  assert.equal(lostText.title(managerLabel("")), "Lost your managing phone?");
  assert.match(lostText.photosNeverCame(1), /^1 photo never reached/);
  assert.match(lostText.photosNeverCame(3), /^3 photos never reached/);
});
