// Pure field-classification and layout helpers for the Nuvori content script.
// The rules mirror the Android app's FormClassifier/UsernameFields (web-relevant parts),
// so a page is read the same way on the phone and in the browser.
// This file runs in the extension's isolated world; it never touches the network,
// storage, or credentials.
// eslint-disable-next-line no-unused-vars
var NuvoriFields = (() => {
  // Qualifiers narrow a purpose ("shipping email") but never are one.
  const QUALIFIERS = new Set(["shipping", "billing", "webauthn"]);
  const USERNAME_HINTS = new Set(["username", "newusername", "emailaddress", "email"]);
  const USERNAME_NAMES = new Set(["username", "email", "emailaddress", "login", "loginemail", "loginusername", "userid",
    "user", "loginid", "loginname", "accountname", "account", "usernameoremail", "emailorusername", "emailorphone",
    "phoneoremail", "identifier", "signinid", "jusername", "sessionusernameoremail"]);
  const NEGATIVE_TOKENS = ["search", "confirm", "verify", "otp", "code", "coupon", "promo", "message", "comment",
    "first", "last", "full", "nick", "display", "refer", "billing", "shipping",
    // Sign-in screens often ask for a server or workspace before the password; that box is not the account.
    "server", "workspace", "domain", "host", "tenant", "company", "organization", "organisation", "captcha", "website"];
  const SECRET_TOKENS = ["password", "passwd", "pwd", "passcode", "contrasena", "motdepasse", "passwort", "kennwort", "senha"];
  // Words a site uses for its account box in a name or id that isn't one of USERNAME_NAMES
  // ("ctl00_txtUserName"), or in its placeholder, aria-label, title or label ("Username/Wizard
  // Number", "Member ID", "Email or phone"). Compared after normalize().
  const USERNAME_WORDS = /username|userid|userlogin|loginid|loginname|loginemail|signinid|signinname|signinemail|memberid|membernumber|membershipnumber|membershipid|loyaltynumber|loyaltyid|rewardsnumber|customerid|customernumber|accountid|accountname|emailorphone|phoneoremail|emailormobile|mobileoremail|emailorusername|usernameoremail|emailor(?!order|confirmation|booking|reservation|tracking)[a-z0-9]{0,24}(?:number|id)|(?<!order|confirmation|booking|reservation|tracking)(?:number|id)oremail|usuario|identifiant|nomdutilisateur|benutzername|anmeldename|utilizador|nomeutente/;
  // A box whose whole label is "Email" (any spelling) is read like type=email: an account box.
  const EMAIL_LABEL = /^(e?mail|emailaddress|youremail|youremailaddress|emailadresse|correo|correoelectronico|courriel|adresseemail|adressedecourriel|enderecodeemail|postaelettronica|indirizzoemail)$/;
  const OTP_HINTS = new Set(["onetimecode", "2faappotpcode"]);
  const OTP_NAMES = new Set(["otp", "totp", "otpcode", "totpcode", "onetimecode", "onetimepassword", "twofactor",
    "twofactorcode", "2fa", "2facode", "mfa", "mfacode", "authcode", "authenticationcode", "authenticatorcode",
    "verificationcode", "approvalscode"]);
  const NEW_WORDS = ["new", "confirm", "repeat", "retype", "verify", "again"];
  const CONFIRM_WORDS = ["confirm", "repeat", "retype", "verify", "again"];
  const CURRENT_WORDS = ["current", "old", "existing"];
  // More names for a confirmation box: "cpassword", "repassword", "re_pwd", "password_check", "pass_conf".
  const CONFIRM_NAMES = /^re(pass|pwd)|^c(pass|pwd)|(pass|pwd|pw|password)(check|conf)|(check|conf)(pass|pwd)/;
  // The words of a password box's label, placeholder or title (English, Spanish, French, German,
  // Portuguese, Italian), read only when its name and id say nothing.
  const CONFIRM_LABEL = /confirm|conferm|repeat|repet|ripet|retype|reenter|verify|again|wiederhol|bestatig|otravez|denouveau|novamente|dinuovo/;
  const NEW_LABEL = /(new|create|choose)(a|your)?password|nuevacontrasena|nouveaumotdepasse|neuespasswort|neueskennwort|novasenha|nuovapassword/;
  const CURRENT_LABEL = /(current|old|existing)password|contrasenaactual|motdepasseactuel|(aktuelles|bisheriges|altes)(passwort|kennwort)|senhaatual|passwordattuale/;
  const ACCOUNT_TYPES = new Set(["", "text", "email"]);
  const OTP_TYPES = new Set(["", "text", "tel", "number", "password"]);
  const SKIPPED_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "image"]);
  // A masked card security code is never a sign-in password, and neither is a masked national ID.
  const CVV_WORDS = /cvv|cvc|csc|cvn|cvd|cardcode|cardverification|cardsecurity|cryptogramme|prufnummer|prufziffer/;
  const ID_NUMBER_WORDS = /(^|\s)(ssn|sin|itin|tin)($|\s)|socialsecurity|socialinsurance|taxid|taxpayer|taxnumber|nationalid|nationalinsurance|dateofbirth|birthdate/;

  // Accents are folded ("Teléfono" reads "telefono", "Straße" "strasse") and letters of other
  // scripts are kept, so a label in any language still has words to read.
  const normalize = (value) => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/ß/g, "ss").replace(/[^\p{L}\p{N}]/gu, "");
  const attr = (input, name) => {
    const value = input?.getAttribute?.(name);
    return typeof value === "string" ? value : typeof input?.[name] === "string" ? input[name] : "";
  };
  const typeOf = (input) => String(input?.type ?? attr(input, "type")).trim().toLowerCase();
  const names = (input) => [attr(input, "name"), attr(input, "id")].filter(Boolean);

  // The autofill field names of the HTML standard (and on/off), plus "password" and GitHub's
  // "2fa-app-otp-code". Browsers ignore any other value, and sites put junk there ("nope",
  // "chrome-off", random strings) just to stop browser autofill, so it never hides a field's words.
  const FIELD_NAMES = new Set(("on off name honorific-prefix given-name additional-name family-name honorific-suffix " +
    "nickname username new-password current-password password one-time-code 2fa-app-otp-code organization-title organization " +
    "street-address address-line1 address-line2 address-line3 address-level4 address-level3 address-level2 address-level1 " +
    "country country-name postal-code cc-name cc-given-name cc-additional-name cc-family-name cc-number cc-exp cc-exp-month " +
    "cc-exp-year cc-csc cc-type transaction-currency transaction-amount language bday bday-day bday-month bday-year sex url " +
    "photo tel tel-country-code tel-national tel-area-code tel-local tel-local-prefix tel-local-suffix tel-extension email impp").split(" "));
  // Contact kinds before a tel or email name; a fax or pager number is no contact phone.
  const CONTACT_KINDS = new Set(["home", "work", "mobile"]);

  /** Autocomplete tokens: lower-case, split on whitespace, qualifiers, section-* and unknown values dropped. */
  function purposeTokens(input) {
    const source = attr(input, "autocomplete") || String(input?.autocomplete || "");
    const tokens = source.toLowerCase().split(/\s+/).filter((token) => token && !QUALIFIERS.has(token) && !token.startsWith("section-") && !CONTACT_KINDS.has(token));
    if (tokens.includes("fax") || tokens.includes("pager")) return ["fax"];
    return tokens.filter((token) => FIELD_NAMES.has(token));
  }
  const purposes = (input) => purposeTokens(input).map(normalize).filter(Boolean);
  const PASSWORD_PURPOSES = new Set(["newpassword", "currentpassword", "password"]);
  const PASSWORD_TEXT = /passw|pwd|passcode|(^|\s)pass\d*($|\s)|contrasena|motdepasse|kennwort|senha/;
  // "new-password" on an address box is the usual trick to stop browser autofill, not a purpose: only
  // a password box has one, or a text box whose own words say password (a revealed "New password").
  const passwordLike = (input, labelOf) => typeOf(input) === "password" || PASSWORD_TEXT.test(fieldText(input, labelOf));
  const explicitPurposes = (input) => purposes(input).filter((token) => token !== "on" && token !== "off" &&
    (!PASSWORD_PURPOSES.has(token) || passwordLike(input)));
  const hasNegative = (texts, negatives = [...NEGATIVE_TOKENS, ...SECRET_TOKENS]) =>
    texts.map(normalize).some((text) => text && negatives.some((word) => text.includes(word)));

  /** USERNAME | PASSWORD | NEW_PASSWORD | OTP | null for one input (ignores visibility). */
  function roleOf(input, labelOf) {
    if (!input) return null;
    const type = typeOf(input);
    // Hidden inputs are never fields the user sees; card details are never a login.
    if (type === "hidden") return null;
    const norm = purposes(input);
    if (norm.some((token) => token.startsWith("cc") || token.startsWith("creditcard"))) return null;
    // Password purposes count only on a password box ("new-password" on an address box stops browser autofill).
    const masked = type === "password";
    if (masked && notLoginSecret(input, labelOf)) return null;
    const secretPurpose = norm.some((token) => PASSWORD_PURPOSES.has(token)) && passwordLike(input, labelOf);
    if (secretPurpose && norm.includes("newpassword")) return "NEW_PASSWORD";
    if (norm.some((token) => OTP_HINTS.has(token))) return "OTP";
    if (secretPurpose) return "PASSWORD";
    // A masked code box is still a code: its name wins over its input type.
    if (!explicitPurposes(input).length && OTP_TYPES.has(type) && names(input).some((name) => OTP_NAMES.has(normalize(name)))) return "OTP";
    if (masked) return "PASSWORD";
    if (isUsernameField(input, labelOf)) return "USERNAME";
    return null;
  }

  /** Recognize account identifiers without guessing from arbitrary text fields. */
  function isUsernameField(input, labelOf) {
    const type = typeOf(input);
    if (!ACCOUNT_TYPES.has(type)) return false;
    const norm = purposes(input);
    if (norm.some((token) => token.startsWith("cc") || token.startsWith("creditcard"))) return false;
    if (norm.some((token) => USERNAME_HINTS.has(token)) || type === "email") return true;
    // An explicit purpose such as one-time-code, name or tel takes precedence.
    if (explicitPurposes(input).length) return false;
    if (names(input).some((name) => USERNAME_NAMES.has(normalize(name)))) return true;
    // The words around the box: a search, code or password box never counts, whatever else it says.
    const label = typeof labelOf === "function" ? String(labelOf(input) || "") : "";
    const texts = [...names(input), attr(input, "placeholder"), attr(input, "aria-label"), attr(input, "title"), label];
    if (hasNegative(texts)) return false;
    return texts.some((text) => USERNAME_WORDS.test(normalize(text)) || EMAIL_LABEL.test(normalize(text)));
  }

  /**
   * A masked box that holds no sign-in password: a card security code ("cvv", "Kartenprüfnummer")
   * or a national ID number ("SSN", "Tax ID"). Card details and ID numbers are never saved or
   * filled as a login.
   */
  function notLoginSecret(input, labelOf) {
    const text = fieldText(input, labelOf);
    return CVV_WORDS.test(text) || /cardpin|atmpin/.test(text) || ID_NUMBER_WORDS.test(text);
  }

  function isPasswordField(input) {
    const role = roleOf(input);
    return role === "PASSWORD" || role === "NEW_PASSWORD";
  }

  function isNewPassword(input) {
    return roleOf(input) === "NEW_PASSWORD";
  }

  /** The words a password box shows: placeholder, aria-label, title and label. */
  const shownText = (input, labelOf) => [attr(input, "placeholder"), attr(input, "aria-label"), attr(input, "title"),
    typeof labelOf === "function" ? String(labelOf(input) || "") : ""].map(normalize).filter(Boolean).join(" ");

  function kindOf(input, labelOf) {
    const norm = purposes(input);
    if (norm.includes("newpassword")) return "NEW";
    if (norm.includes("currentpassword")) return "CURRENT";
    const list = names(input).map(normalize).filter(Boolean);
    if (list.some((name) => NEW_WORDS.some((word) => name.includes(word)) || name.endsWith("2") || CONFIRM_NAMES.test(name))) return "NEW";
    if (list.some((name) => CURRENT_WORDS.some((word) => name.includes(word)))) return "CURRENT";
    // Names such as "pw1" say nothing: read what the box shows ("Confirm new password", "Current password").
    const shown = shownText(input, labelOf);
    if (CURRENT_LABEL.test(shown)) return "CURRENT";
    if (NEW_LABEL.test(shown)) return "NEW";
    return "PLAIN";
  }

  const confirmsPassword = (input, labelOf) => names(input).map(normalize)
    .some((name) => name && (CONFIRM_WORDS.some((word) => name.includes(word)) || name.endsWith("2") || CONFIRM_NAMES.test(name))) ||
    CONFIRM_LABEL.test(shownText(input, labelOf));

  /**
   * Split password fields into { current, fresh } using only unambiguous shapes:
   * a lone field, registration (password + confirmation), or change (current + new + confirmation).
   * Returns null for anything else, including a plain password beside one marked only as new.
   */
  function splitPasswords(secrets, labelOf) {
    // A later box that says "Confirm password" or "Enter it again" is a new password's confirmation
    // (never the first: a re-sign-in page may ask for the password "again").
    const kinds = secrets.map((input, index) => {
      const kind = kindOf(input, labelOf);
      return kind === "PLAIN" && index > 0 && confirmsPassword(input, labelOf) ? "NEW" : kind;
    });
    if (secrets.length === 1) return kinds[0] === "NEW" ? { current: null, fresh: secrets } : { current: secrets[0], fresh: [] };
    if (secrets.length === 2) {
      if (kinds[1] !== "NEW") return null;
      if (kinds[0] === "CURRENT") return { current: secrets[0], fresh: [secrets[1]] };
      if (kinds[0] === "NEW" || confirmsPassword(secrets[1], labelOf)) return { current: null, fresh: secrets };
      return null;
    }
    if (secrets.length === 3 && kinds[1] === "NEW" && kinds[2] === "NEW" && kinds[0] !== "NEW") {
      return { current: secrets[0], fresh: secrets.slice(1) };
    }
    return null;
  }

  /** The plain input just before a lone password, when nothing in its form is recognizably the account. */
  function precedingAccount(members, password) {
    for (let index = members.indexOf(password) - 1; index >= 0; index--) {
      const candidate = members[index];
      // A "Remember me" box or a button between the account and the password is skipped.
      if (SKIPPED_TYPES.has(typeOf(candidate))) continue;
      if (roleOf(candidate) === "OTP") return null;
      if (explicitPurposes(candidate).length || hasNegative(names(candidate))) return null;
      // Many sites sign in with a phone number or an e-mail; a name or address part is never the account.
      const detail = profileRoleOf(candidate);
      if (detail && detail !== "phone" && detail !== "email") return null;
      return ACCOUNT_TYPES.has(typeOf(candidate)) ? candidate : null;
    }
    return null;
  }

  const isPin = (input) => {
    const mode = attr(input, "inputmode").toLowerCase();
    const pattern = attr(input, "pattern");
    return mode === "numeric" || mode === "decimal" || /^(\\d|\[0-9\])[*+{]/.test(pattern);
  };

  /**
   * The role of `input`, where `secret(input)` says the page showed it as a password field earlier: a "show
   * password" button turns it into a text field, and it is still the password when the form is sent.
   */
  function secretRole(input, secret, labelOf) {
    const role = roleOf(input, labelOf);
    if (role === "PASSWORD" || role === "NEW_PASSWORD" || typeOf(input) === "hidden" || !secret(input) || notLoginSecret(input, labelOf)) return role;
    return purposes(input).includes("newpassword") ? "NEW_PASSWORD" : "PASSWORD";
  }

  /**
   * Classify the credential form the user is working in.
   * `inputs`: inputs in document order. `options.live(input)`: visible and enabled.
   * `options.groupOf(input)`: the input's form (or null outside a form). `options.focused`: breaks ties.
   * Returns { kind, username, password, fresh, otp, pin } or null when unsure.
   * kind: "login" | "register" | "change" | "username" | "otp".
   */
  function classifyForm(inputs, { live = () => true, groupOf = (input) => input?.form ?? null, focused = null, secret = () => false, labelOf } = {}) {
    const items = inputs.filter((input) => input === focused || live(input)).map((input) => ({ input, role: secretRole(input, secret, labelOf), group: groupOf(input) }));
    // A masked "Security code" beside a card number is the card's code, not a password.
    for (const item of items) {
      if (item.role === "PASSWORD" && CARD_CONTEXT_CODE.test(fieldText(item.input, labelOf)) &&
          items.some((other) => other.group === item.group && cardRoleOf(other.input, labelOf) === "number")) item.role = null;
    }
    const credentialGroups = [...new Set(items.filter((item) => ["PASSWORD", "NEW_PASSWORD", "OTP"].includes(item.role)).map((item) => item.group))];
    if (!credentialGroups.length) {
      // A username-only step (password on the next page): exactly one candidate.
      const only = items.filter((item) => item.role === "USERNAME");
      return only.length === 1 ? { kind: "username", username: only[0].input, password: null, fresh: [], otp: null, pin: false } : null;
    }
    let group = credentialGroups[0];
    if (credentialGroups.length > 1) {
      // Several forms hold credentials (sign-in plus sign-up, say): only the focused one is safe.
      const focusedGroup = focused ? groupOf(focused) : undefined;
      if (focusedGroup === undefined || !credentialGroups.includes(focusedGroup)) return null;
      group = focusedGroup;
    }
    const members = items.filter((item) => item.group === group);
    const secrets = members.filter((item) => item.role === "PASSWORD" || item.role === "NEW_PASSWORD").map((item) => item.input);
    const codes = members.filter((item) => item.role === "OTP").map((item) => item.input);
    const usernames = members.filter((item) => item.role === "USERNAME").map((item) => item.input);
    if (codes.length > 1) return null;
    // A one-time-code screen on its own.
    if (codes.length && !secrets.length && !usernames.length) return { kind: "otp", username: null, password: null, fresh: [], otp: codes[0], pin: false };
    // A sign-in that also asks for the code on the same form is still a sign-in: the account and
    // password fill together, and the code field is never part of that fill (factors never mix).
    const otp = codes[0] || null;
    const split = splitPasswords(secrets, labelOf);
    if (!split) return null;
    const order = members.map((item) => item.input);
    const anchor = order.indexOf(secrets[0]);
    let username = null;
    for (const candidate of usernames) if (order.indexOf(candidate) < anchor) username = candidate;
    // The one account box after the password only in a real form: outside one, it can be a footer newsletter.
    if (!username && usernames.length === 1 && group !== null) username = usernames[0];
    if (!username && !usernames.length && secrets.length === 1 && split.current) username = precedingAccount(order, split.current);
    const kind = split.current && split.fresh.length ? "change" : split.current ? "login" : "register";
    return { kind, username, password: split.current, fresh: split.fresh, otp, pin: Boolean(split.current && isPin(split.current)) };
  }

  /**
   * Decide whether focusing `focused` should offer saved logins: "password", "username",
   * "username-step" (identifier-first page, no password yet), or null.
   */
  function suggestionKind(focused, inputs, options = {}) {
    const form = classifyForm(inputs, { ...options, focused });
    if (!form || !focused) return null;
    if (form.kind === "username") return form.username === focused ? "username-step" : null;
    if (form.kind !== "login" && form.kind !== "change") return null;
    if (focused === form.password) return "password";
    if (focused === form.username) return "username";
    return null;
  }

  /**
   * The new-password fields of the sign-up or change-password form that `focused` is one of:
   * { kind, fresh, username, rules }, or null (a sign-in form, or any other field). `rules` holds
   * what limits a new password there: the first `passwordrules` text (focused field first), the
   * smallest `maxlength` and the largest `minlength` of those fields (0 when none).
   */
  function newPasswordFields(focused, inputs, options = {}) {
    const form = classifyForm(inputs, { ...options, focused });
    if (!form || !focused || (form.kind !== "register" && form.kind !== "change") || !form.fresh.includes(focused)) return null;
    const fields = [focused, ...form.fresh.filter((input) => input !== focused)];
    const limit = (input, name) => {
      const value = Number.parseInt(attr(input, name), 10);
      return Number.isSafeInteger(value) && value > 0 ? value : 0;
    };
    const maxima = fields.map((input) => limit(input, "maxlength")).filter(Boolean);
    const text = fields.map((input) => attr(input, "passwordrules").trim()).find(Boolean) || "";
    return {
      kind: form.kind, fresh: form.fresh, username: form.username,
      rules: { passwordrules: text.slice(0, 2048), maxLength: maxima.length ? Math.min(...maxima) : 0, minLength: Math.max(0, ...fields.map((input) => limit(input, "minlength"))) },
    };
  }

  /** The username and password fields Nuvori should fill for the focused field. */
  function pairFields(focused, inputs, options = {}) {
    const form = classifyForm(inputs, { ...options, focused });
    if (!form) return { username: null, password: null };
    if (form.kind === "username") return { username: form.username === focused ? focused : null, password: null };
    if (form.kind !== "login" && form.kind !== "change") return { username: null, password: null };
    if (focused !== form.password && focused !== form.username) return { username: null, password: null };
    return { username: form.username, password: form.password };
  }

  /**
   * Read the login a user just submitted from one form's inputs. Returns { username, password } or null.
   * New-password fields win (registration or change); confirmations must match.
   */
  function pickCaptureFields(inputs, live = () => true, { allowPasswordOnly = false, secret = () => false, labelOf } = {}) {
    const form = classifyForm(inputs, { live: (input) => !input.disabled && live(input), groupOf: () => null, secret, labelOf });
    if (!form || !["login", "register", "change"].includes(form.kind)) return null;
    const candidates = form.fresh.length ? form.fresh : [form.password];
    const password = candidates[0]?.value;
    if (typeof password !== "string" || !password || candidates.some((input) => input.value !== password)) return null;
    let username = typeof form.username?.value === "string" && form.username.value.trim() ? form.username : null;
    // Identifier-first pages often keep the account name in a hidden username field.
    if (!username) username = inputs.find((input) => purposes(input).includes("username") && typeof input.value === "string" && input.value.trim()) || null;
    // A form without an account field gives an empty username: a password-only sign-in, a
    // password change in a site's settings, or a "set your password" step. The background then
    // names the account (the previous step, or the one login saved for the site of a change form)
    // or the save card asks for it. A numeric PIN with no account field is never a login.
    if (!username) {
      if (!allowPasswordOnly || form.pin) return null;
      // A masked number shaped like a US SSN (123-45-6789) is no password-only sign-in.
      if (/^\d{3}-?\d{2}-?\d{4}$/.test(password.trim())) return null;
      return password.length > 4096 ? null : { username: "", password, kind: form.kind };
    }
    const name = username.value.trim();
    if (name.length > 1024 || password.length > 4096) return null;
    return { username: name, password, kind: form.kind };
  }

  // A button that sends a sign-in, sign-up or password change from script (type="button", or an
  // element with role="button"), by its words. "Show password" and similar toggles never count.
  const SUBMIT_WORDS = /sign\s*in|log\s*in|signin|login|sign\s*up|signup|register|create|join|continue|next|submit|save|update|change|reset|confirm|verify|proceed|done|unlock|enter|^go$|^ok$/i;
  const TOGGLE_WORDS = /show|hide|reveal|toggle|visib|unmask|peek|eye|forgot|cancel|back|close/i;

  /**
   * What a click on a button means for a capture: "submit" (it sends its form), "toggle" (it
   * shows or hides a password, or it leaves the form) or null (unknown). `button`: { tag, type,
   * text, label, pressed }, where `label` is its aria-label or title and `pressed` its aria-pressed.
   */
  function buttonIntent({ tag = "", type = "", text = "", label = "", pressed = null } = {}) {
    const words = `${String(label || "")} ${String(text || "")}`.replace(/\s+/g, " ").trim().slice(0, 80);
    if (pressed !== null && pressed !== undefined) return "toggle";
    const kind = String(type || "").toLowerCase();
    const element = String(tag || "").toUpperCase();
    // A real submit button sends its form whatever it says.
    if ((element === "BUTTON" && (kind === "submit" || kind === "")) || (element === "INPUT" && (kind === "submit" || kind === "image"))) return "submit";
    if (!words || TOGGLE_WORDS.test(words)) return words ? "toggle" : null;
    return SUBMIT_WORDS.test(words) ? "submit" : null;
  }

  /**
   * The account name a user just entered on an identifier-first page (the password comes on the
   * next page), or "". Only a page whose one credential field is the account name counts.
   */
  function pickUsernameStep(inputs, live = () => true, { secret = () => false, labelOf } = {}) {
    const form = classifyForm(inputs, { live: (input) => !input.disabled && live(input), groupOf: () => null, secret, labelOf });
    if (!form || form.kind !== "username") return "";
    const name = typeof form.username?.value === "string" ? form.username.value.trim() : "";
    return name && name.length <= 1024 ? name : "";
  }

  // ---------------------------------------------------------------------------
  // Cards, addresses and one-time codes. Every rule reads the field's own attributes plus the
  // optional label text the caller passes in `labelOf(input)`; nothing here reads the page.

  const CARD_PURPOSES = { ccnumber: "number", ccname: "name", ccgivenname: "name", ccfamilyname: "name",
    ccexp: "exp", ccexpmonth: "expMonth", ccexpyear: "expYear", cccsc: "cvv" };
  const PROFILE_PURPOSES = { name: "name", givenname: "given", familyname: "family", email: "email", tel: "phone",
    telnational: "phone", streetaddress: "address1", addressline1: "address1", addressline2: "address2",
    addressline3: "unit", addresslevel2: "city", addresslevel1: "state", postalcode: "postalCode",
    country: "country", countryname: "country", bday: "birthDate", bdayday: "birthDay", bdaymonth: "birthMonth", bdayyear: "birthYear" };
  /** The birth date roles: a whole date in one field, or one part of it. */
  const BIRTH_ROLES = new Set(["birthDate", "birthDay", "birthMonth", "birthYear"]);
  const TEXT_TYPES = new Set(["", "text", "tel", "email", "number", "search", "select-one", "textarea", "url"]);
  // Also a travel or booking search box ("Pick-up location", "Enter a city, zip code or airport"):
  // an address typed there starts the page's own search, which can replace the form being filled.
  const NOT_DETAILS = /search|lookup|finder|findaddress|findyouraddress|starttyping|coupon|promo|voucher|gift|captcha|referral|newsletter|comment|message|quantity|qty|pickup|dropoff|returnlocation|airport|departure|arrival|flyingfrom|flyingto|travelfrom|travelto|wherefrom|whereto/;
  // "2fa" never as part of "fax" (a field named "22faxphone" is a fax number, not a code).
  const CODE_WORDS = /otp|totp|onetime|2fa(?!x)|twofa(?!x)|twofactor|2step|twostep|mfa|authcode|authenticat|verificationcode|verifycode|securitycode|logincode|signincode|6digit|sixdigit|8digit|(^|\s)otc($|\s)|saotcc|code(we|you)(sent|texted|emailed|received)|(sms|text|texted|emailed)code/;
  // "Security code" in a few languages: a card's code only beside a card number.
  const CARD_CONTEXT_CODE = /securitycode|securitynumber|codigodeseguridad|codigodeseguranca|codicedisicurezza|codedesecurite|sicherheitscode/;
  const AUTHENTICATOR_WORDS = /authenticat|totp|2fa(?!x)|twofa(?!x)|twofactor|2step|twostep|mfa/;

  /** Lower-case letters and digits of the field's name, id, placeholder, aria-label, title and label. */
  function fieldText(input, labelOf) {
    const label = typeof labelOf === "function" ? String(labelOf(input) || "") : "";
    return [attr(input, "name"), attr(input, "id"), attr(input, "placeholder"), attr(input, "aria-label"), attr(input, "title"), label]
      .map(normalize).filter(Boolean).join(" ");
  }

  const maxLength = (input) => {
    const value = Number.parseInt(attr(input, "maxlength") || String(input?.maxLength ?? ""), 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  /** The card part a field holds, or null. `securitycode` alone is a card code only beside a card number. */
  function cardRoleOf(input, labelOf) {
    // A masked box is at most the security code (many checkouts mask it), never another card part.
    if (typeOf(input) === "password") return purposes(input).includes("cccsc") || CVV_WORDS.test(fieldText(input, labelOf)) ? "cvv" : null;
    // A month picker is at most the whole expiry: by its cc-exp purpose or its expiry words, never a birth month.
    if (typeOf(input) === "month") {
      if (purposes(input).includes("ccexp")) return "exp";
      return !explicitPurposes(input).length && EXPIRY_WORDS.test(fieldText(input, labelOf)) ? "exp" : null;
    }
    if (!TEXT_TYPES.has(typeOf(input)) || typeOf(input) === "email") return null;
    for (const token of purposes(input)) if (CARD_PURPOSES[token]) return CARD_PURPOSES[token];
    if (explicitPurposes(input).length) return null;
    const text = fieldText(input, labelOf);
    if (!text || NOT_DETAILS.test(text)) return null;
    if (CVV_WORDS.test(text)) return "cvv";
    if (/nameoncard|cardholder|holdername|ccname|ccuname|cardname|cardusername|nameoncc|titulardelatarjeta|nombreenlatarjeta|titulaire|nomsurlacarte|karteninhaber|nomenocartao|intestatario/.test(text)) return "name";
    if (EXPIRY_WORDS.test(text)) {
      if (/month|(^|[^m])mm($|[^y])/.test(text) && !/mmyy|year/.test(text)) return "expMonth";
      if (/year|yyyy|(^|[^m])yy$/.test(text) && !/mmyy|month/.test(text)) return "expYear";
      return "exp";
    }
    // Not a loyalty, store, library or ID card's number (India's PAN and Aadhaar), and not a "confirm card number" box.
    if (CARD_NUMBER_WORDS.test(text) && !OTHER_CARD_WORDS.test(text) && !CARD_CONFIRM_WORDS.test(text)) return "number";
    return null;
  }

  const EXPIRY_WORDS = /expir|expdate|validthru|validtill|validuntil|ccexp|cardexp|mmyy|mmaa|vencimiento|caducidad|ablauf|gultigbis|validade|vencimento|scadenza/;
  const CARD_NUMBER_WORDS = /cardnumber|cardno|ccnumber|ccnum|creditcard|debitcard|cardnum|numerodetarjeta|numerotarjeta|numerodecarte|numerodelacarte|kartennummer|numerodocartao|numerocartao|numerodellacarta|numerocarta|^pan$/;
  const OTHER_CARD_WORDS = /name|holder|type|brand|loyalty|reward|member|library|store|club|pancard|aadhaar|aadhar|insurance|idcard|identity|ration|voter|medicare|health/;
  const CARD_CONFIRM_WORDS = /confirm|reenter|retype|repeat|verify|again/;

  /**
   * A box that asks for the payment card's number again ("Confirm card number"): never part of the
   * number (it doesn't split it), but a card fill puts the whole number in it too.
   */
  function confirmsCardNumber(input, labelOf) {
    if (!TEXT_TYPES.has(typeOf(input)) || typeOf(input) === "email" || explicitPurposes(input).length) return false;
    const text = fieldText(input, labelOf);
    return CARD_NUMBER_WORDS.test(text) && !OTHER_CARD_WORDS.test(text) && CARD_CONFIRM_WORDS.test(text);
  }

  /** A separate expiry month or year (or a security code) only counts beside a card number. */
  function cardContextRole(input, labelOf) {
    if (typeOf(input) === "password") return CARD_CONTEXT_CODE.test(fieldText(input, labelOf)) ? "cvv" : null;
    if (!TEXT_TYPES.has(typeOf(input))) return null;
    const text = fieldText(input, labelOf);
    if (/(^|\s)(month|mm|expmonth)(\s|$)|month/.test(text) && !/year/.test(text)) return "expMonth";
    if (/(^|\s)(year|yy|yyyy|expyear)(\s|$)|year/.test(text) && !/month/.test(text)) return "expYear";
    if (CARD_CONTEXT_CODE.test(text)) return "cvv";
    return null;
  }

  /**
   * The field text for an address part. A label's aside in brackets or after a dash ("Phone (we may
   * message you about your delivery)", "Mobile - we will text you a code") is left out, so a word
   * there doesn't hide the field or change its part.
   */
  function profileText(input, labelOf) {
    const label = typeof labelOf === "function" ? String(labelOf(input) || "") : "";
    const core = label.replace(/\([^)]*\)?/g, " ").replace(/\s[-\u2013\u2014:]\s.*$/, " ");
    return fieldText(input, () => core);
  }

  /** The profile part a field holds, or null. */
  function profileRoleOf(input, labelOf) {
    const type = typeOf(input);
    // A date input holds only a birth date here.
    if (!TEXT_TYPES.has(type) && type !== "date") return null;
    for (const token of purposes(input)) {
      if (token.startsWith("cc")) return null;
      if (PROFILE_PURPOSES[token]) {
        const role = PROFILE_PURPOSES[token];
        return type === "date" && role !== "birthDate" ? null : role;
      }
    }
    if (explicitPurposes(input).length) return null;
    if (type === "email") return "email";
    if (type === "tel") return "phone";
    const text = profileText(input, labelOf);
    if (type === "date") return text && BIRTH_WORDS.test(text) ? "birthDate" : null;
    // "user" alone is no account word: Rails and Django forms name fields "user[first_name]".
    if (!text || NOT_DETAILS.test(text) || /username|userid|login|password|contrasena|motdepasse|passwort|senha|otp|code(?!postal)/.test(text) && !/postcode|zipcode|pincode|postalcode/.test(text)) return null;
    if (BIRTH_WORDS.test(text)) return birthPartOf(input, text);
    if (/email|emailaddress|correo|courriel|postaelettronica/.test(text)) return "email";
    // A fax number is not the contact phone.
    if (/fax/.test(text)) return null;
    // "phon" covers short names such as "homephon" and "cellphon".
    if (/phone|phon($|\s)|mobile|telephone|cellnumber|contactnumber|telefon|movil|celular|cellulare|handynummer|mobilnummer/.test(text)) return "phone";
    if (/fullname|yourname|customername|contactname|recipientname|nombrecompleto|nomecompleto|nomcomplet/.test(text)) return "name";
    if (/firstname|(^|\s)fname($|\s)|givenname|forename|prenom|vorname|primeironome/.test(text)) return "given";
    if (/lastname|(^|\s)lname($|\s)|surname|familyname|apellido|nachname|nomdefamille|sobrenome|cognome/.test(text)) return "family";
    if (/zip|postal|postcode|pincode|postleitzahl|(^|\s)plz|(^|\s)(cep|cap)($|\s)/.test(text)) return "postalCode";
    if (/country|(^|\s)(pais|pays|paese|land)($|\s)|paisregion/.test(text)) return "country";
    if (/address2|addressline2|addr2|line2|complemento|adresszusatz/.test(text)) return "address2";
    // Apartment, suite and unit numbers are their own part, as on the phone (address-line3).
    if (/apartment|suite|(^|\s)apt|(^|\s)unit($|\s|no|number)|flatno|flatnumber|houseno|housenumber|housename|building|addressline3|address3|addr3|line3/.test(text)) return "unit";
    // Never "ip" inside "shipping": only an IP address box is left out.
    if (/address1|addressline1|addr1|line1|street|^address|address$|shippingaddress|billingaddress|direccion|adresse|indirizzo|endereco|(^|\s)calle|strasse|(^|\s)rue($|\s)|logradouro/.test(text) &&
        !/email|(^|\s)ip(addr[a-z]*|adress[a-z]*)?($|\s)|instruction|nickname|addresstype/.test(text)) return "address1";
    if (/city|town|locality|ciudad|localidad|ville|stadt|(^|\s)ort($|\s)|wohnort|cidade|citta|comune|municipio/.test(text)) return "city";
    if (/(^|[^a-z])(state|province|region|county)($|[^a-z])|^state|state$|province|region|(^|\s)(estado|provincia|bundesland)($|\s)/.test(text) && !/statement/.test(text)) return "state";
    if (/fullname|^name$|^name\s|\sname$|yourname|customername|contactname|recipientname|shippingname|billingname/.test(text)) return "name";
    return null;
  }

  // "Birthdate", "Date of birth", "DOB", "bday": normalized text, so "Birth Day" reads "birthday" too.
  const BIRTH_WORDS = /birth|(^|\s)dob|bday/;
  const MONTHS_SHORT = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  /**
   * Which part of a birth date a field holds. A drop-down tells by its entries (12 months, up to
   * 31 days, four-digit years), since "Birth Day" and "Birthday" read the same once normalized.
   * A text field tells by its words; with none, it holds the whole date.
   */
  function birthPartOf(input, text) {
    if (typeOf(input) === "select-one") {
      const entries = [...(input.options || [])].map((option) => String(option.text ?? option.textContent ?? "").trim().toLowerCase())
        .filter((entry) => entry && /[a-z0-9]/.test(entry));
      const numbers = entries.map((entry) => /^\d+$/.test(entry) ? Number(entry) : null).filter((n) => n !== null);
      if (entries.filter((entry) => MONTHS_SHORT.some((month) => entry.startsWith(month) || entry.includes(` ${month}`))).length >= 12) return "birthMonth";
      if (numbers.length >= 20 && numbers.every((n) => n >= 1900 && n <= 2100)) return "birthYear";
      if (numbers.length >= 28 && numbers.length <= 31 && numbers.every((n) => n >= 1 && n <= 31)) return "birthDay";
      if (numbers.length === 12 && numbers.every((n) => n >= 1 && n <= 12)) return "birthMonth";
    }
    const rest = text.replace(/birthday|bday|birthdate|dateofbirth/g, " ");
    if (/month|(^|\s)mm($|\s)/.test(rest)) return "birthMonth";
    if (/year|(^|\s)yy(yy)?($|\s)/.test(rest)) return "birthYear";
    if (/day|(^|\s)dd($|\s)/.test(rest)) return "birthDay";
    return typeOf(input) === "select-one" ? null : "birthDate";
  }

  /** "1990-07-04" as { year: "1990", month: "07", day: "04" }, or null for anything else. */
  function birthDateParts(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
    return match ? { year: match[1], month: match[2], day: match[3] } : null;
  }

  // "MM-DD-YYYY", "dd/mm/yyyy", "YYYY.MM.DD", "MMDDYYYY": three parts, each letter once.
  const DATE_PATTERN = /(?:^|[^a-z])(d{1,2}|m{1,2}|y{2,4})([./\- ]?)(d{1,2}|m{1,2}|y{2,4})\2(d{1,2}|m{1,2}|y{2,4})(?:$|[^a-z])/i;
  const YEAR_FIRST = /^(ja|zh|ko|hu|lt|sv|mn|fa)\b/i;
  const MONTH_FIRST = /^[a-z]{2,3}-(us|ph|fm|mh|pw|as|gu|mp|vi|um)\b/i;

  /**
   * A birth date written the way one field asks for it: a date input takes "1990-07-04"; a pattern
   * on the field ("MM-DD-YYYY" in its placeholder, label or hint) is followed; otherwise the page's
   * language decides (07/04/1990 in the US, 1990-07-04 in Japan, 04/07/1990 elsewhere).
   */
  function birthDateText(input, iso, { labelOf, hintOf, locale = "" } = {}) {
    const parts = birthDateParts(iso);
    if (!parts) return "";
    if (typeOf(input) === "date") return `${parts.year}-${parts.month}-${parts.day}`;
    const sources = [attr(input, "placeholder"), attr(input, "aria-label"), attr(input, "title"),
      typeof labelOf === "function" ? labelOf(input) : "", typeof hintOf === "function" ? hintOf(input) : ""];
    for (const source of sources) {
      const match = DATE_PATTERN.exec(String(source || ""));
      if (!match) continue;
      const tokens = [match[1], match[3], match[4]].map((token) => token.toLowerCase());
      if (new Set(tokens.map((token) => token[0])).size !== 3) continue;
      const piece = (token) => token[0] === "y" ? (token.length === 2 ? parts.year.slice(2) : parts.year)
        : token[0] === "m" ? (token.length === 1 ? String(Number(parts.month)) : parts.month)
        : token.length === 1 ? String(Number(parts.day)) : parts.day;
      return tokens.map(piece).join(match[2]);
    }
    const lang = String(locale || "");
    if (YEAR_FIRST.test(lang)) return `${parts.year}-${parts.month}-${parts.day}`;
    if (MONTH_FIRST.test(lang)) return `${parts.month}/${parts.day}/${parts.year}`;
    return `${parts.day}/${parts.month}/${parts.year}`;
  }

  /**
   * What fills one part of a birth date: the choices a drop-down may list it as, the first of them
   * typed into a text field. A year field two characters long takes "90".
   */
  function birthChoices(role, iso, input, options = {}) {
    const parts = birthDateParts(iso);
    if (!parts) return [];
    if (role === "birthDate") { const text = birthDateText(input, iso, options); return text ? [text] : []; }
    if (role === "birthDay") return [parts.day, String(Number(parts.day))];
    if (role === "birthMonth") return monthChoices(parts.month);
    if (role === "birthYear") return maxLength(input) === 2 ? [parts.year.slice(2), parts.year] : [parts.year, parts.year.slice(2)];
    return [];
  }

  /** True for a one-time-code field: the login classifier's OTP role or code words in its labels. */
  function isCodeField(input, labelOf) {
    if (roleOf(input) === "OTP") return true;
    const type = typeOf(input);
    if (!["", "text", "tel", "number", "password"].includes(type) || explicitPurposes(input).some((token) => token !== "onetimecode")) return false;
    const text = fieldText(input, labelOf);
    // A delivery "Security code (gate code)" or door code is no sign-in code.
    return Boolean(text) && CODE_WORDS.test(text) && !NOT_DETAILS.test(text) && !/card|cvv|cvc|zip|postal|pincode|gate|door|entrycode|buzzer|intercom|alarm/.test(text);
  }

  const CODE_BOX_TYPES = new Set(["", "text", "tel", "number", "password"]);
  /**
   * One box of a split code: maxlength 1, or a numeric box with no maxlength (maxlength is ignored
   * on type=number, so code libraries leave it out) that is small (size 1 or 2) or says "digit" or
   * code words.
   */
  function isCodeBox(input, labelOf) {
    if (!CODE_BOX_TYPES.has(typeOf(input))) return false;
    const max = maxLength(input);
    if (max === 1) return true;
    if (max) return false;
    const numeric = typeOf(input) === "number" || ["numeric", "decimal"].includes(attr(input, "inputmode").toLowerCase());
    if (!numeric) return false;
    const size = Number.parseInt(attr(input, "size"), 10);
    if (size > 0 && size <= 2) return true;
    const text = fieldText(input, labelOf);
    return /digit|character|ziffer|digito|chiffre|cifra/.test(text) || CODE_WORDS.test(text) || purposes(input).includes("onetimecode");
  }

  /** Single-character boxes in a row (4 to 8 of them, side by side): a split one-time code. */
  function codeBoxes(focused, fields, live = () => true, labelOf) {
    if (!isCodeBox(focused, labelOf)) return [];
    const boxes = fields.filter((input) => input === focused || (live(input) && isCodeBox(input, labelOf)));
    const index = boxes.indexOf(focused);
    if (index < 0) return [];
    // The run of consecutive boxes that contains the focused one.
    let start = index;
    while (start > 0 && fields.indexOf(boxes[start - 1]) === fields.indexOf(boxes[start]) - 1) start--;
    let end = index;
    while (end < boxes.length - 1 && fields.indexOf(boxes[end + 1]) === fields.indexOf(boxes[end]) + 1) end++;
    const run = boxes.slice(start, end + 1);
    return run.length >= 4 && run.length <= 8 ? run : [];
  }

  /**
   * Several card-number boxes are one split number only when they sit side by side and are sized
   * for groups of digits: each has maxlength 2 to 6, or there are 3 to 5 boxes with no longer
   * maxlength. Otherwise only one is the number: the one marked cc-number, else the first.
   */
  function splitNumber(numbers, seen) {
    const at = numbers.map((input) => seen.indexOf(input));
    const adjacent = at.every((position, index) => index === 0 || position === at[index - 1] + 1);
    const sized = numbers.every((input) => maxLength(input) >= 2 && maxLength(input) <= 6) ||
      (numbers.length >= 3 && numbers.every((input) => maxLength(input) <= 6));
    if (adjacent && sized && numbers.length <= 5) return numbers;
    return [numbers.find((input) => purposes(input).includes("ccnumber")) || numbers[0]];
  }

  /**
   * The card, address and code fields among `fields` (inputs, selects and text areas of one form,
   * in document order). Card fields win over address fields; a code never mixes with either.
   */
  function detailFields(fields, { labelOf, live = () => true } = {}) {
    const card = { number: [], confirm: [], name: null, exp: null, expMonth: null, expYear: null, cvv: null };
    const profile = {};
    const seen = fields.filter((input) => live(input));
    for (const input of seen) {
      const role = cardRoleOf(input, labelOf);
      if (role === "number") card.number.push(input);
      else if (role && !card[role]) card[role] = input;
    }
    if (card.number.length > 1) card.number = splitNumber(card.number, seen);
    if (card.number.length) {
      // A month or year box counts only after the card number: a date of birth before it never takes the expiry.
      for (const input of seen.slice(seen.indexOf(card.number[0]) + 1)) {
        if (card.number.includes(input) || Object.values(card).includes(input)) continue;
        if (confirmsCardNumber(input, labelOf)) { card.confirm.push(input); continue; }
        const role = cardContextRole(input, labelOf);
        if (role && !card[role]) card[role] = input;
      }
    }
    const cardInputs = new Set([...card.number, ...card.confirm, card.name, card.exp, card.expMonth, card.expYear, card.cvv].filter(Boolean));
    for (const input of seen) {
      if (cardInputs.has(input)) continue;
      const role = profileRoleOf(input, labelOf);
      if (role && !profile[role]) profile[role] = input;
    }
    // "Confirm email" boxes after the email: an address fill types the same email into them.
    const emailConfirm = profile.email ? seen.slice(seen.indexOf(profile.email) + 1)
      .filter((input) => !cardInputs.has(input) && profileRoleOf(input, labelOf) === "email" && isConfirmField(input, labelOf)) : [];
    return { card, profile, cardInputs, emailConfirm };
  }

  /**
   * What focusing `focused` should offer besides logins: "card", "profile", "code", "code-weak"
   * (a code field without authenticator wording: offer only matching codes) or null.
   */
  function detailKind(focused, fields, options = {}) {
    if (!focused) return null;
    // A card's "Security code" beside its number is the card's, never a sign-in code.
    const { card, profile, cardInputs } = detailFields(fields, options);
    if (card.number.length && cardInputs.has(focused)) return "card";
    if (isCodeField(focused, options.labelOf) || codeBoxes(focused, fields, options.live, options.labelOf).length) {
      return AUTHENTICATOR_WORDS.test(fieldText(focused, options.labelOf)) || purposes(focused).includes("onetimecode") ? "code" : "code-weak";
    }
    const profileInputs = Object.values(profile);
    if (!profileInputs.includes(focused)) return null;
    // One lone email box is usually a newsletter; an address form has several parts.
    const explicit = purposes(focused).some((token) => PROFILE_PURPOSES[token]);
    return profileInputs.length >= 2 || (explicit && !["email", "phone"].includes(Object.keys(profile).find((key) => profile[key] === focused)))
      ? "profile" : null;
  }

  // ---------------------------------------------------------------------------
  // Card values

  function luhn(digits) {
    if (!/^\d{12,19}$/.test(digits)) return false;
    let sum = 0;
    for (let index = 0; index < digits.length; index++) {
      let digit = Number(digits[digits.length - 1 - index]);
      if (index % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
      sum += digit;
    }
    return sum % 10 === 0;
  }

  /** "MM/YY" from what a page holds ("7/2029", "0729", "07 / 29"), or "". Mirrors the Rust check. */
  function normalizeExpiry(value) {
    const text = String(value ?? "").trim();
    let month; let year;
    const parts = text.split(/\s*[/-]\s*/);
    if (parts.length === 2 && /^\d{1,2}$/.test(parts[0]) && /^\d{2}(\d{2})?$/.test(parts[1])) [month, year] = parts;
    else if (/^\d{4}$|^\d{6}$/.test(text)) { month = text.slice(0, 2); year = text.slice(2); }
    else return "";
    const m = Number(month);
    if (!(m >= 1 && m <= 12)) return "";
    if (year.length === 4) { if (!year.startsWith("20")) return ""; year = year.slice(2); }
    return `${String(m).padStart(2, "0")}/${year}`;
  }

  /**
   * The text to type into a combined expiry field, shaped by its type, placeholder and length:
   * "MM/YY" by default, "MM / YY", "MMYY", "MM/YYYY" or "MMYYYY" as the hint or the maxlength asks,
   * "YYYY-MM" for type=month. "" when no shape fits the field's maxlength.
   */
  function expiryText(input, expiry) {
    const [month, year] = String(expiry).split("/");
    if (!month || !year) return "";
    if (typeOf(input) === "month") return `20${year}-${month}`;
    const hint = `${attr(input, "placeholder")} ${attr(input, "aria-label")}`.toLowerCase();
    const max = maxLength(input);
    const shape = /(?:^|[^a-z])(?:mm|mo)(\s*[/-]\s*|\s+|)(yyyy|aaaa|jjjj|yy|aa|jj)(?![a-z])/.exec(hint);
    const make = (separator, digits) => `${month}${separator}${digits === 4 ? `20${year}` : year}`;
    const shaped = shape ? make(/[/-]/.test(shape[1]) ? shape[1] : shape[1] ? " " : "", shape[2].length) : "";
    if (shaped && (!max || shaped.length <= max)) return shaped;
    // No hint (or one that doesn't fit): go by the maxlength alone.
    if (!max) return make("/", /yyyy|aaaa|jjjj/.test(hint) ? 4 : 2);
    if (max === 4) return make("", 2);
    if (max === 5) return make("/", 2);
    if (max === 6) return make("", 4);
    if (max >= 7) return make("/", /(^|[^y])yy([^y]|$)/.test(hint) && !/yyyy/.test(hint) ? 2 : 4);
    return "";
  }

  /** The option value of `select` (its `options` list) that matches one of `wanted`, or null. */
  function optionValue(select, wanted) {
    const options = [...(select?.options || [])];
    const want = wanted.map((value) => String(value).trim().toLowerCase()).filter(Boolean);
    for (const value of want) {
      const hit = options.find((option) => String(option.value).trim().toLowerCase() === value)
        || options.find((option) => String(option.text ?? option.textContent ?? "").trim().toLowerCase() === value);
      if (hit) return hit.value;
    }
    return null;
  }

  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

  /** Values a month field might use for month `mm` ("07"): 07, 7, July, Jul. */
  function monthChoices(mm) {
    const number = Number(mm);
    const name = MONTHS[number - 1] || "";
    return [mm, String(number), name, name.slice(0, 3), `${mm} - ${name}`, `${mm} - ${name.slice(0, 3)}`];
  }

  /** Values a year field might use for "YY": 2029, 29. */
  function yearChoices(yy) {
    return [`20${yy}`, yy];
  }

  /** The number, name and expiry a user just typed into a payment form, never the security code. */
  function pickCardCapture(fields, options = {}) {
    const { card } = detailFields(fields, options);
    if (!card.number.length) return null;
    const digits = card.number.map((input) => String(input.value ?? "")).join("").replace(/[\s-]/g, "");
    if (!luhn(digits)) return null;
    // A month picker holds "YYYY-MM".
    const picked = card.exp && typeOf(card.exp) === "month" ? /^(\d{4})-(\d{2})$/.exec(String(card.exp.value ?? "")) : null;
    let expiry = picked ? normalizeExpiry(`${picked[2]}/${picked[1]}`) : card.exp ? normalizeExpiry(card.exp.value) : "";
    if (!expiry && card.expMonth && card.expYear) {
      const month = String(card.expMonth.value ?? "").trim();
      const year = String(card.expYear.value ?? "").trim();
      expiry = normalizeExpiry(`${month}/${year}`);
    }
    const name = String(card.name?.value ?? "").trim().slice(0, 200);
    return { number: digits, name, expiry };
  }

  /** An address the user just submitted: a street plus a city or postal code. */
  function pickProfileCapture(fields, options = {}) {
    const { profile } = detailFields(fields, options);
    const value = (role) => {
      const input = profile[role];
      if (!input) return "";
      // A drop-down still on its placeholder ("Choose...", value "") holds nothing.
      const option = typeOf(input) === "select-one" ? input.options?.[input.selectedIndex] : null;
      const raw = typeOf(input) === "select-one"
        ? (option && String(option.value ?? "").trim() ? String(option.text ?? option.value ?? "") : "")
        : String(input.value ?? "");
      return raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 256);
    };
    const address1 = value("address1");
    if (!address1 || !(value("city") || value("postalCode"))) return null;
    const name = value("name") || [value("given"), value("family")].filter(Boolean).join(" ");
    return { name, email: value("email"), phone: value("phone"), address1, address2: value("address2"), unit: value("unit"),
      city: value("city"), state: value("state"), postalCode: value("postalCode"), country: value("country") };
  }

  /** Place a dropdown under (or above) a field, clamped to the viewport. */
  function placeDropdown(rect, size, viewport, { gap = 4, margin = 8, minWidth = 280, maxWidth = 360 } = {}) {
    const available = Math.max(0, viewport.width - margin * 2);
    const width = Math.min(Math.max(rect.width, minWidth), maxWidth, available);
    const left = Math.min(Math.max(rect.left, margin), Math.max(margin, viewport.width - width - margin));
    const below = rect.bottom + gap;
    const spaceBelow = viewport.height - below - margin;
    const spaceAbove = rect.top - gap - margin;
    const placement = size.height <= spaceBelow || spaceBelow >= spaceAbove ? "below" : "above";
    let top = placement === "below" ? below : rect.top - gap - size.height;
    top = Math.min(Math.max(top, margin), Math.max(margin, viewport.height - size.height - margin));
    return { top: Math.round(top), left: Math.round(left), width: Math.round(width), placement };
  }

  /** True when a field's box is not collapsed and is at least partly inside the viewport horizontally. */
  function boxIsUsable(rect, viewport) {
    if (!rect || rect.width < 4 || rect.height < 4) return false;
    return rect.right > 0 && rect.left < viewport.width;
  }

  // ---------------------------------------------------------------------------
  // Fitting values to the field that takes them (fill). Pure: each reads only the field's own
  // attributes, its options and the label text the caller passes.

  const optionText = (option) => String(option?.text ?? option?.textContent ?? "").trim().toLowerCase();
  const chosenOptions = (select) => [...(select?.options || [])].filter((option) => String(option.value ?? "").trim() !== "");

  /**
   * The month option of `select` for month `mm` ("07"), read as a person reads the list: by the
   * month's name ("July", "Jul", "07 (Jul)"), then by the number the text starts with, then by
   * value; a list whose values run 0-11 (January is 0) gets the value one less. null when none.
   */
  function monthOption(select, mm) {
    const number = Number(mm);
    if (!(number >= 1 && number <= 12)) return null;
    const options = chosenOptions(select);
    const name = MONTHS[number - 1];
    const words = new RegExp(`(^|[^a-z])(${name}|${name.slice(0, 3)}${number === 9 ? "|sept" : ""})([^a-z]|$)`);
    const named = options.filter((option) => words.test(optionText(option)));
    if (named.length === 1) return named[0].value;
    const numbered = options.filter((option) => Number((/^0?(\d{1,2})(?!\d)/.exec(optionText(option)) || [])[1]) === number);
    if (numbered.length === 1) return numbered[0].value;
    const values = options.map((option) => String(option.value).trim());
    if (values.includes("0") && !values.includes("12") && values.every((value) => /^\d{1,2}$/.test(value))) {
      const index = values.indexOf(String(number - 1));
      return index >= 0 ? options[index].value : null;
    }
    return optionValue(select, monthChoices(mm));
  }

  /** The year to type into an expiry-year text field: "28" for a 2-character or "YY" field, else "2028"; "" if neither fits. */
  function yearText(input, yy, labelOf) {
    const label = typeof labelOf === "function" ? String(labelOf(input) || "") : "";
    const hint = `${attr(input, "placeholder")} ${attr(input, "aria-label")} ${label}`.toLowerCase();
    const max = maxLength(input);
    const short = /(^|[^y])yy([^y]|$)|(^|[^a])aa([^a]|$)|(^|[^j])jj([^j]|$)/.test(hint) && !/yyyy|aaaa|jjjj/.test(hint);
    if (max === 2 || (short && max !== 4)) return max === 1 ? "" : yy;
    return max && max < 4 ? "" : `20${yy}`;
  }

  /**
   * The option of `select` for an address part: exactly by value or text, else (state and country
   * only) the one option that reads the same through `keyOf` ("United States" → "US" or "USA",
   * "TX" → "Texas" or value "43"). null when none or more than one option matches.
   */
  function matchOption(select, role, value, keyOf) {
    const exact = optionValue(select, [value]);
    if (exact !== null) return exact;
    if (typeof keyOf !== "function" || !["state", "country"].includes(role)) return null;
    const want = keyOf(role, value);
    if (!want) return null;
    const options = chosenOptions(select);
    for (const read of [(option) => option.value, (option) => optionText(option)]) {
      const hits = options.filter((option) => keyOf(role, read(option)) === want);
      if (hits.length === 1) return hits[0].value;
      if (hits.length > 1) return null;
    }
    return null;
  }

  /**
   * `text` shaped for the field, or null when it can't hold it: a phone as digits (without a
   * leading US "1") for type=number or a short maxlength, a ZIP+4 as 5 digits for a 5-character
   * box, a postcode without spaces when that fits. Never a value longer than maxlength, never a
   * non-number in type=number.
   */
  function fitValue(input, role, text) {
    const type = typeOf(input);
    const max = maxLength(input);
    let value = String(text ?? "");
    const zip = /^(\d{5})-?(\d{4})$/.exec(value.replace(/\s+/g, ""));
    if (role === "phone" && (type === "number" || (max && value.length > max))) value = nationalDigits(value);
    if (role === "postalCode" && (type === "number" || (max && value.length > max))) {
      if (zip) value = type !== "number" && max >= 9 ? zip[1] + zip[2] : zip[1];
      else if (!max || value.replace(/[\s-]/g, "").length <= max) value = value.replace(/[\s-]/g, "");
    }
    if (type === "number" && !/^-?\d+(\.\d+)?$/.test(value)) return null;
    if (max && value.length > max) return null;
    return value;
  }

  /** A phone's digits, without the leading "1" of an 11-digit US number. */
  function nationalDigits(value) {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  }

  /**
   * Boxes that together take one value ("512" "555" "0100", ZIP "100" "0001"): `start` and the
   * text boxes right after it in `fields`, each with a maxlength, whose maxlengths add up to
   * `total` exactly. A box that reads as another address part ends the run. [] when there's none.
   */
  function splitBoxes(start, fields, total, role, labelOf) {
    const run = [];
    let sum = 0;
    for (let index = fields.indexOf(start); index >= 0 && index < fields.length && run.length < 4 && sum < total; index++) {
      const box = fields[index];
      const other = box !== start && profileRoleOf(box, labelOf);
      if (!["", "text", "tel", "number"].includes(typeOf(box)) || !maxLength(box) || (other && other !== role)) break;
      run.push(box);
      sum += maxLength(box);
    }
    return run.length > 1 && sum === total ? run : [];
  }

  /** `text`'s digits cut into pieces of `lengths`, or null when they don't add up. */
  function splitDigits(text, lengths) {
    const digits = String(text ?? "").replace(/\D/g, "");
    if (!lengths.length || lengths.reduce((sum, length) => sum + length, 0) !== digits.length) return null;
    let at = 0;
    return lengths.map((length) => digits.slice(at, at += length));
  }

  /** The autocomplete section of a field ("shipping", "billing", "section-a"), or "". */
  function sectionToken(input) {
    const source = attr(input, "autocomplete") || String(input?.autocomplete || "");
    return source.toLowerCase().split(/\s+/).filter((token) => token === "shipping" || token === "billing" || token.startsWith("section-")).join(" ");
  }

  /** "given" or "family" for a cardholder box marked cc-given-name or cc-family-name, else "". */
  function cardNamePart(input) {
    const tokens = purposes(input);
    return tokens.includes("ccgivenname") ? "given" : tokens.includes("ccfamilyname") ? "family" : "";
  }

  /** A box that asks for a value again ("Confirm card number", "Re-enter email"). */
  function isConfirmField(input, labelOf) {
    const text = fieldText(input, labelOf);
    return CONFIRM_WORDS.some((word) => text.includes(word)) || text.includes("reenter");
  }

  return {
    roleOf, isUsernameField, isPasswordField, isNewPassword, splitPasswords, classifyForm,
    suggestionKind, newPasswordFields, pairFields, pickCaptureFields, pickUsernameStep, buttonIntent, placeDropdown, boxIsUsable,
    cardRoleOf, profileRoleOf, isCodeField, codeBoxes, detailFields, detailKind, BIRTH_ROLES, birthDateText, birthChoices,
    luhn, normalizeExpiry, expiryText, optionValue, monthChoices, yearChoices, pickCardCapture, pickProfileCapture,
    monthOption, yearText, matchOption, fitValue, nationalDigits, splitBoxes, splitDigits, sectionToken, cardNamePart, isConfirmField,
  };
})();
