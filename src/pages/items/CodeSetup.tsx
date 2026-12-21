import { useState, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import { ClipboardPaste, ScanLine } from "lucide-react";
import { Button } from "../../components/Button";
import { CountdownRing } from "../../components/Display";
import { Dialog } from "../../components/Dialog";
import { FormSection } from "../../components/FormParts";
import { InfoButton } from "../../components/InfoButton";
import { StatusBanner } from "../../components/Status";
import { useNow } from "../../app/hooks";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type CodeSetupFields, type VaultEntry } from "../../lib/api";
import { isSetupLink, loginForCode, readClipboardFind, readPicture, type Picture } from "../../lib/codeSetup";
import { codeLabel } from "../../lib/linkedCode";
import { groupCode } from "../../lib/format";
import { useTotpCodes } from "../codes/useTotp";
import { codeSetupText as text } from "../../text/code-setup";
import { codeText, strings } from "../../strings";
import "../p2-sync.css";
import "./code-setup.css";

/** What a QR or link put in the form. */
export type SetupFill = { title: string; primaryValue: string; secondaryValue: string; totpAlgorithm: string; totpDigits: number; totpPeriod: number };

type Notice = { kind: "success" | "error" | "warning"; message: string } | null;

const message = (failure: unknown, fallback: string) => typeof failure === "string" ? failure : fallback;

/** Reads one QR from a picture with the zxing the app already bundles. The canvas is cleared after. */
async function decodePicture(picture: Picture): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.putImageData(new ImageData(picture.rgba, picture.width, picture.height), 0, 0);
    const { BrowserQRCodeReader } = await import("@zxing/browser");
    return new BrowserQRCodeReader().decodeFromCanvas(canvas).getText();
  } catch {
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    picture.rgba.fill(0);
  }
}

/** Reads a dropped or pasted picture file as the import dialog does (a data URL; the page allows no blob: images). */
async function decodeFile(file: File): Promise<string | null> {
  if (file.size > 20 * 1024 * 1024) return null;
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const { BrowserQRCodeReader } = await import("@zxing/browser");
    return (await new BrowserQRCodeReader().decodeFromImageUrl(url)).getText();
  } catch {
    return null;
  }
}

const fromFields = (fields: CodeSetupFields): SetupFill => ({
  title: fields.issuer, primaryValue: fields.account, secondaryValue: fields.secret,
  totpAlgorithm: fields.algorithm, totpDigits: fields.digits, totpPeriod: fields.period,
});

/**
 * Add code's first section (CODE-3): Paste QR or link, Read QR on screen, or drop the QR's picture
 * on it; a QR or link pasted anywhere in the form works too. A setup link is read by the backend
 * with the import's rules; a picture by zxing here. Nothing is saved until the form is.
 */
export function CodeSetupSection({ onFill, children }: { onFill: (fill: SetupFill) => void; children: ReactNode }) {
  const [busy, setBusy] = useState<"" | "paste" | "screen">("");
  const [notice, setNotice] = useState<Notice>(null);
  const [snipped, setSnipped] = useState(false);

  const readLink = async (link: string) => {
    const fields = await api.codeSetupLink(link.trim()).catch(() => null);
    if (!fields) {
      setNotice({ kind: "error", message: link.trim().toLowerCase().startsWith("otpauth-migration:") ? text.transferQr : text.notSetupQr });
      return false;
    }
    onFill(fromFields(fields));
    setNotice({ kind: "success", message: text.filled });
    return true;
  };

  /** A QR's text: a setup link, a transfer QR, or something else. */
  const readQr = async (qr: string | null, missing: string) => {
    if (qr === null) { setNotice({ kind: "error", message: missing }); return false; }
    if (qr.trim().toLowerCase().startsWith("otpauth-migration:")) { setNotice({ kind: "error", message: text.transferQr }); return false; }
    return readLink(qr);
  };

  const paste = async () => {
    setBusy("paste"); setNotice(null);
    try {
      const found = readClipboardFind(await api.codeSetupClipboard());
      if (found.kind === "link") await readLink(found.text);
      else if (found.kind === "picture") { if (await readQr(await decodePicture(found.picture), text.noQrInPicture)) setSnipped(true); }
      else setNotice({ kind: "error", message: text.nothingInClipboard });
    } catch (failure) {
      setNotice({ kind: "error", message: message(failure, text.nothingInClipboard) });
    } finally {
      setBusy("");
    }
  };

  const readScreen = async () => {
    setBusy("screen"); setNotice(null);
    try {
      const picture = readPicture(await api.codeSetupScreen());
      await readQr(picture ? await decodePicture(picture) : null, text.noQrOnScreen);
    } catch (failure) {
      setNotice({ kind: "error", message: message(failure, text.noQrOnScreen) });
    } finally {
      setBusy("");
    }
  };

  const readFile = async (file: File) => {
    setBusy("paste"); setNotice(null);
    try { if (await readQr(await decodeFile(file), text.noQrInPicture)) setSnipped(true); } finally { setBusy(""); }
  };

  // Ctrl+V anywhere in the form: a QR picture or a setup link fills it; other text pastes as usual.
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
    const pasted = event.clipboardData.getData("text/plain");
    if (file) { event.preventDefault(); void readFile(file); }
    else if (isSetupLink(pasted)) { event.preventDefault(); setBusy("paste"); void readLink(pasted).finally(() => setBusy("")); }
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if ([...event.dataTransfer.items].some((item) => item.kind === "file" && item.type.startsWith("image/"))) event.preventDefault();
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    void readFile(file);
  };

  return (
    <div className="code-setup" onPaste={onPaste} onDragOver={onDragOver} onDrop={onDrop}>
      <FormSection title={text.section}>
        <span className="p2-line is-muted">{text.line}<InfoButton topic={text.infoTitle} title={text.infoTitle}>{text.info}</InfoButton></span>
        <div className="button-row">
          <Button icon={ClipboardPaste} onClick={() => void paste()} busy={busy === "paste"} disabled={busy !== ""}>{text.paste}</Button>
          <Button icon={ScanLine} onClick={() => void readScreen()} busy={busy === "screen"} disabled={busy !== ""}>{text.readScreen}</Button>
        </div>
        {busy && <p className="muted small" role="status">{text.reading}</p>}
        {notice && <StatusBanner kind={notice.kind}>{notice.message}</StatusBanner>}
        {snipped && <StatusBanner kind="warning">{text.snipWarning}</StatusBanner>}
      </FormSection>
      {children}
    </div>
  );
}

/**
 * Shown once a new code is saved: the live code, large, to type on the site, and when exactly one
 * login fits the code, "Link to GitHub · octocat?". Link writes the login's existing Linked code;
 * Not now changes nothing and isn't remembered anywhere.
 */
export function NewCodeDialog({ code, onClose }: { code: VaultEntry | null; onClose: () => void }) {
  const { entries, upsertEntry } = useVault();
  const toast = useToast();
  const now = useNow(1000, code !== null);
  const live = useTotpCodes(code ? [code] : [], now).get(code?.id ?? "");
  const [answered, setAnswered] = useState(false);
  const [linking, setLinking] = useState(false);
  const login = code && !answered ? loginForCode(code, entries) : null;
  const loginName = login ? codeLabel(login) : "";

  const close = () => { setAnswered(false); onClose(); };
  const link = async () => {
    if (!login || !code) return;
    setLinking(true);
    try {
      const saved = await api.saveEntry({ ...login, groupIds: [...(login.groupIds ?? [])], linkedAuthenticatorId: code.id });
      upsertEntry(saved);
      toast.success(text.linked(loginName));
      setAnswered(true);
    } catch (failure) {
      toast.error(failure, text.linkFailed);
    } finally {
      setLinking(false);
    }
  };

  return (
    <Dialog open={code !== null} onClose={close} title={text.newCodeTitle} size="sm" locked={linking}
      footer={<Button variant="primary" onClick={close} disabled={linking}>{text.done}</Button>}>
      {code && <div className="form-stack">
        <div className="detail-field detail-code new-code">
          <div className="detail-field-text">
            <span className="detail-label">{codeLabel(code)}</span>
            <span className="code-value">{live?.value ? groupCode(live.value) : "••• •••"}</span>
            {live?.next && live.seconds <= 5 && <span className="code-next">{codeText.next(groupCode(live.next))}</span>}
          </div>
          <div className="detail-actions">{live && <CountdownRing seconds={live.seconds} period={live.period} />}</div>
        </div>
        <p className="muted">{text.typeIt}</p>
        {login && (
          <div className="new-code-link">
            <span className="p2-line">{text.linkQuestion(loginName)}<InfoButton topic={strings.linkedCode} title={strings.linkedCode}>{text.linkInfo}</InfoButton></span>
            <div className="button-row">
              <Button onClick={() => void link()} busy={linking}>{text.link}</Button>
              <Button variant="ghost" onClick={() => setAnswered(true)} disabled={linking}>{text.notNow}</Button>
            </div>
          </div>
        )}
      </div>}
    </Dialog>
  );
}
