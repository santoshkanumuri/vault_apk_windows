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
  const SECRET_TOKENS = ["password", "passwd", "pwd", "passcode"];
  // Words a site uses for its account box in a name or id that isn't one of USERNAME_NAMES
  // ("ctl00_txtUserName"), or in its placeholder, aria-label, title or label ("Username/Wizard
  // Number", "Member ID", "Email or phone"). Compared after normalize().
  const USERNAME_WORDS = /username|userid|userlogin|loginid|loginname|loginemail|signinid|signinname|signinemail|memberid|membernumber|membershipnumber|membershipid|loyaltynumber|loyaltyid|rewardsnumber|customerid|customernumber|accountid|accountname|emailorphone|phoneoremail|emailormobile|mobileoremail|emailorusername|usernameoremail|emailor(?!order|confirmation|booking|reservation|tracking)[a-z0-9]{0,24}(?:number|id)|(?<!order|confirmation|booking|reservation|tracking)(?:number|id)oremail/;
  const OTP_HINTS = new Set(["onetimecode", "2faappotpcode"]);
  const OTP_NAMES = new Set(["otp", "totp", "otpcode", "totpcode", "onetimecode", "onetimepassword", "twofactor",
    "twofactorcode", "2fa", "2facode", "mfa", "mfacode", "authcode", "authenticationcode", "authenticatorcode",
    "verificationcode", "approvalscode"]);
  const NEW_WORDS = ["new", "confirm", "repeat", "retype", "verify", "again"];
  const CONFIRM_WORDS = ["confirm", "repeat", "retype", "verify", "again"];
  const CURRENT_WORDS = ["current", "old", "existing"];
  const ACCOUNT_TYPES = new Set(["", "text", "email"]);
  const OTP_TYPES = new Set(["", "text", "tel", "number", "password"]);

  const normalize = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const attr = (input, name) => {
    const value = input?.getAttribute?.(name);
    return typeof value === "string" ? value : typeof input?.[name] === "string" ? input[name] : "";
  };
  const typeOf = (input) => String(input?.type ?? attr(input, "type")).trim().toLowerCase();
  const names = (input) => [attr(input, "name"), attr(input, "id")].filter(Boolean);

  /** Autocomplete tokens: lower-case, split on whitespace, qualifiers and section-* dropped. */
  function purposeTokens(input) {
    const source = attr(input, "autocomplete") || String(input?.autocomplete || "");
    return source.toLowerCase().split(/\s+/).filter((token) => token && !QUALIFIERS.has(token) && !token.startsWith("section-"));
  }
  const purposes = (input) => purposeTokens(input).map(normalize).filter(Boolean);
  const explicitPurposes = (input) => purposes(input).filter((token) => token !== "on" && token !== "off");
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
    if (norm.includes("newpassword")) return "NEW_PASSWORD";
    if (norm.some((token) => OTP_HINTS.has(token))) return "OTP";
    if (norm.includes("password") || norm.includes("currentpassword")) return "PASSWORD";
    // A masked code box is still a code: its name wins over its input type.
    if (!explicitPurposes(input).length && OTP_TYPES.has(type) && names(input).some((name) => OTP_NAMES.has(normalize(name)))) return "OTP";
    if (type === "password") return "PASSWORD";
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
    return texts.some((text) => USERNAME_WORDS.test(normalize(text)));
  }

  function isPasswordField(input) {
    const role = roleOf(input);
    return role === "PASSWORD" || role === "NEW_PASSWORD";
  }

  function isNewPassword(input) {
    return roleOf(input) === "NEW_PASSWORD";
  }

  function kindOf(input) {
    const norm = purposes(input);
    if (norm.includes("newpassword")) return "NEW";
    if (norm.includes("currentpassword")) return "CURRENT";
    const list = names(input).map(normalize).filter(Boolean);
    if (list.some((name) => NEW_WORDS.some((word) => name.includes(word)) || name.endsWith("2"))) return "NEW";
    if (list.some((name) => CURRENT_WORDS.some((word) => name.includes(word)))) return "CURRENT";
    return "PLAIN";
  }

  const confirmsPassword = (input) => names(input).map(normalize)
    .some((name) => name && (CONFIRM_WORDS.some((word) => name.includes(word)) || name.endsWith("2")));

  /**
   * Split password fields into { current, fresh } using only unambiguous shapes:
   * a lone field, registration (password + confirmation), or change (current + new + confirmation).
   * Returns null for anything else, including a plain password beside one marked only as new.
   */
  function splitPasswords(secrets) {
    const kinds = secrets.map(kindOf);
    if (secrets.length === 1) return kinds[0] === "NEW" ? { current: null, fresh: secrets } : { current: secrets[0], fresh: [] };
    if (secrets.length === 2) {
      if (kinds[1] !== "NEW") return null;
      if (kinds[0] === "CURRENT") return { current: secrets[0], fresh: [secrets[1]] };
      if (kinds[0] === "NEW" || confirmsPassword(secrets[1])) return { current: null, fresh: secrets };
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
    if (role === "PASSWORD" || role === "NEW_PASSWORD" || typeOf(input) === "hidden" || !secret(input)) return role;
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
    const split = splitPasswords(secrets);
    if (!split) return null;
    const order = members.map((item) => item.input);
    const anchor = order.indexOf(secrets[0]);
    let username = null;
    for (const candidate of usernames) if (order.indexOf(candidate) < anchor) username = candidate;
    if (!username && usernames.length === 1) username = usernames[0];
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
  function pickCaptureFields(inputs, live = () => true, { allowPasswordOnly = false, secret = () => false } = {}) {
    const form = classifyForm(inputs, { live: (input) => !input.disabled && live(input), groupOf: () => null, secret });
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
  function pickUsernameStep(inputs, live = () => true, { secret = () => false } = {}) {
    const form = classifyForm(inputs, { live: (input) => !input.disabled && live(input), groupOf: () => null, secret });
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
    country: "country", countryname: "country" };
  const TEXT_TYPES = new Set(["", "text", "tel", "email", "number", "search", "select-one", "textarea", "url"]);
  // Also a travel or booking search box ("Pick-up location", "Enter a city, zip code or airport"):
  // an address typed there starts the page's own search, which can replace the form being filled.
  const NOT_DETAILS = /search|coupon|promo|voucher|gift|captcha|referral|newsletter|comment|message|quantity|qty|pickup|dropoff|returnlocation|airport|departure|arrival|flyingfrom|flyingto|travelfrom|travelto|wherefrom|whereto/;
  // "2fa" never as part of "fax" (a field named "22faxphone" is a fax number, not a code).
  const CODE_WORDS = /otp|totp|onetime|2fa(?!x)|twofa(?!x)|twofactor|2step|twostep|mfa|authcode|authenticat|verificationcode|verifycode|securitycode|logincode|signincode|6digit|sixdigit|8digit/;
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
    if (!TEXT_TYPES.has(typeOf(input)) || typeOf(input) === "email") return null;
    for (const token of purposes(input)) if (CARD_PURPOSES[token]) return CARD_PURPOSES[token];
    if (explicitPurposes(input).length) return null;
    const text = fieldText(input, labelOf);
    if (!text || NOT_DETAILS.test(text)) return null;
    if (/cvv|cvc|csc|cvn|cardcode|cardverification|cardsecurity|cvd/.test(text)) return "cvv";
    if (/nameoncard|cardholder|holdername|ccname|ccuname|cardname|cardusername|nameoncc/.test(text)) return "name";
    if (/expir|expdate|validthru|validtill|validuntil|ccexp|cardexp|mmyy|mmaa/.test(text)) {
      if (/month|(^|[^m])mm($|[^y])/.test(text) && !/mmyy|year/.test(text)) return "expMonth";
      if (/year|yyyy|(^|[^m])yy$/.test(text) && !/mmyy|month/.test(text)) return "expYear";
      return "exp";
    }
    if (/cardnumber|cardno|ccnumber|ccnum|creditcard|debitcard|cardnum|numerodetarjeta|kartennummer|^pan$/.test(text) &&
        !/name|holder|type|brand/.test(text)) return "number";
    return null;
  }

  /** A separate expiry month or year (or a security code) only counts beside a card number. */
  function cardContextRole(input, labelOf) {
    if (!TEXT_TYPES.has(typeOf(input))) return null;
    const text = fieldText(input, labelOf);
    if (/(^|\s)(month|mm|expmonth)(\s|$)|month/.test(text) && !/year/.test(text)) return "expMonth";
    if (/(^|\s)(year|yy|yyyy|expyear)(\s|$)|year/.test(text) && !/month/.test(text)) return "expYear";
    if (/securitycode|securitynumber/.test(text)) return "cvv";
    return null;
  }

  /** The profile part a field holds, or null. */
  function profileRoleOf(input, labelOf) {
    const type = typeOf(input);
    if (!TEXT_TYPES.has(type)) return null;
    for (const token of purposes(input)) {
      if (token.startsWith("cc")) return null;
      if (PROFILE_PURPOSES[token]) return PROFILE_PURPOSES[token];
    }
    if (explicitPurposes(input).length) return null;
    if (type === "email") return "email";
    if (type === "tel") return "phone";
    const text = fieldText(input, labelOf);
    if (!text || NOT_DETAILS.test(text) || /user|login|password|otp|code(?!postal)/.test(text) && !/postcode|zipcode|pincode|postalcode/.test(text)) return null;
    if (/email|emailaddress/.test(text)) return "email";
    // A fax number is not the contact phone.
    if (/fax/.test(text)) return null;
    // "phon" covers short names such as "homephon" and "cellphon".
    if (/phone|phon($|\s)|mobile|telephone|cellnumber|contactnumber/.test(text)) return "phone";
    if (/fullname|yourname|customername|contactname|recipientname/.test(text)) return "name";
    if (/firstname|(^|\s)fname($|\s)|givenname|forename/.test(text)) return "given";
    if (/lastname|(^|\s)lname($|\s)|surname|familyname/.test(text)) return "family";
    if (/zip|postal|postcode|pincode/.test(text)) return "postalCode";
    if (/country/.test(text)) return "country";
    if (/address2|addressline2|addr2|line2/.test(text)) return "address2";
    // Apartment, suite and unit numbers are their own part, as on the phone (address-line3).
    if (/apartment|suite|(^|\s)apt|(^|\s)unit($|\s|no|number)|flatno|flatnumber|houseno|housenumber|building/.test(text)) return "unit";
    if (/address1|addressline1|addr1|line1|street|^address|address$|shippingaddress|billingaddress/.test(text) && !/email|ip/.test(text)) return "address1";
    if (/city|town|locality/.test(text)) return "city";
    if (/(^|[^a-z])(state|province|region|county)($|[^a-z])|^state|state$|province|region/.test(text) && !/statement/.test(text)) return "state";
    if (/fullname|^name$|^name\s|\sname$|yourname|customername|contactname|recipientname|shippingname|billingname/.test(text)) return "name";
    return null;
  }

  /** True for a one-time-code field: the login classifier's OTP role or code words in its labels. */
  function isCodeField(input, labelOf) {
    if (roleOf(input) === "OTP") return true;
    const type = typeOf(input);
    if (!["", "text", "tel", "number", "password"].includes(type) || explicitPurposes(input).some((token) => token !== "onetimecode")) return false;
    const text = fieldText(input, labelOf);
    return Boolean(text) && CODE_WORDS.test(text) && !NOT_DETAILS.test(text) && !/card|cvv|cvc|zip|postal|pincode/.test(text);
  }

  /** Single-digit boxes in a row (maxlength 1): a split one-time code. */
  function codeBoxes(focused, fields, live = () => true) {
    if (maxLength(focused) !== 1) return [];
    const boxes = fields.filter((input) => input === focused || (live(input) && maxLength(input) === 1 &&
      ["", "text", "tel", "number", "password"].includes(typeOf(input))));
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
   * The card, address and code fields among `fields` (inputs, selects and text areas of one form,
   * in document order). Card fields win over address fields; a code never mixes with either.
   */
  function detailFields(fields, { labelOf, live = () => true } = {}) {
    const card = { number: [], name: null, exp: null, expMonth: null, expYear: null, cvv: null };
    const profile = {};
    const seen = fields.filter((input) => live(input));
    for (const input of seen) {
      const role = cardRoleOf(input, labelOf);
      if (role === "number") card.number.push(input);
      else if (role && !card[role]) card[role] = input;
    }
    if (card.number.length) {
      for (const input of seen) {
        if (card.number.includes(input) || Object.values(card).includes(input)) continue;
        const role = cardContextRole(input, labelOf);
        if (role && !card[role]) card[role] = input;
      }
    }
    const cardInputs = new Set([...card.number, card.name, card.exp, card.expMonth, card.expYear, card.cvv].filter(Boolean));
    for (const input of seen) {
      if (cardInputs.has(input)) continue;
      const role = profileRoleOf(input, labelOf);
      if (role && !profile[role]) profile[role] = input;
    }
    return { card, profile, cardInputs };
  }

  /**
   * What focusing `focused` should offer besides logins: "card", "profile", "code", "code-weak"
   * (a code field without authenticator wording: offer only matching codes) or null.
   */
  function detailKind(focused, fields, options = {}) {
    if (!focused) return null;
    if (isCodeField(focused, options.labelOf) || codeBoxes(focused, fields, options.live).length) {
      return AUTHENTICATOR_WORDS.test(fieldText(focused, options.labelOf)) || purposes(focused).includes("onetimecode") ? "code" : "code-weak";
    }
    const { card, profile, cardInputs } = detailFields(fields, options);
    if (card.number.length && cardInputs.has(focused)) return "card";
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
    let expiry = card.exp ? normalizeExpiry(card.exp.value) : "";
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
    cardRoleOf, profileRoleOf, isCodeField, codeBoxes, detailFields, detailKind,
    luhn, normalizeExpiry, expiryText, optionValue, monthChoices, yearChoices, pickCardCapture, pickProfileCapture,
    monthOption, yearText, matchOption, fitValue, nationalDigits, splitBoxes, splitDigits, sectionToken, cardNamePart, isConfirmField,
  };
})();
