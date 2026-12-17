import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({ URL });
vm.runInContext(readFileSync(new URL("./fields.js", import.meta.url), "utf8"), context);
const F = context.NuvoriFields;

let nextId = 0;
function input(type = "text", attrs = {}, value = "") {
  const node = { type, value, disabled: false, form: attrs.form ?? null, key: attrs.key ?? `field-${++nextId}` };
  const attributes = { ...attrs };
  delete attributes.form;
  delete attributes.key;
  node.getAttribute = (name) => (name in attributes ? attributes[name] : null);
  node.autocomplete = attributes.autocomplete || "";
  return node;
}

test("autocomplete hints are case-insensitive and ignore section, shipping, billing and webauthn qualifiers", () => {
  assert.equal(F.roleOf(input("text", { autocomplete: "section-login USERNAME" })), "USERNAME");
  assert.equal(F.roleOf(input("text", { autocomplete: "username webauthn" })), "USERNAME");
  assert.equal(F.roleOf(input("password", { autocomplete: "Current-Password" })), "PASSWORD");
  assert.equal(F.roleOf(input("password", { autocomplete: "section-a New-Password" })), "NEW_PASSWORD");
  assert.equal(F.roleOf(input("email", { autocomplete: "billing email" })), "USERNAME");
});

test("hidden inputs and card fields never count", () => {
  assert.equal(F.roleOf(input("hidden", { autocomplete: "username" }, "alice")), null);
  assert.equal(F.roleOf(input("password", { autocomplete: "cc-csc" })), null);
  assert.equal(F.roleOf(input("text", { autocomplete: "cc-number" })), null);
  assert.equal(F.roleOf(input("text", { name: "search" })), null);
  assert.equal(F.roleOf(input("text", { name: "login_email" })), "USERNAME");
  assert.equal(F.roleOf(input("text", { name: "otp" })), "OTP");
  assert.equal(F.roleOf(input("text", { name: "email", autocomplete: "tel" })), null, "an explicit purpose wins over the name");
});

test("a plain sign-in form pairs the account with the password from either field", () => {
  const user = input("email");
  const pass = input("password");
  const fields = [input("text", { name: "q" }), user, pass];
  assert.equal(F.suggestionKind(user, fields), "username");
  assert.equal(F.suggestionKind(pass, fields), "password");
  const pair = F.pairFields(user, fields);
  assert.equal(pair.username, user);
  assert.equal(pair.password, pass);
});

test("a lone password falls back to the nearest preceding plain input as the username", () => {
  const plain = input("text", { name: "acct" });
  const pass = input("password");
  assert.equal(F.pairFields(pass, [plain, pass]).username, plain);
  assert.equal(F.pairFields(pass, [input("text", { name: "promo_code" }), pass]).username, null, "a named non-account field is never guessed");
});

test("a server, workspace or captcha box before a lone password is not the username (Android NEGATIVE_TOKENS)", () => {
  const pass = input("password");
  for (const name of ["server", "workspace", "domain", "host_name", "tenant", "company", "organization", "organisation", "captcha", "website"]) {
    assert.equal(F.pairFields(pass, [input("text", { name }), pass]).username, null, name);
    assert.equal(F.pickCaptureFields([input("text", { name }, "acme"), input("password", {}, "secret")]), null, `${name} is never saved as a username`);
  }
});

test("the box before a lone password is read as the vectors shared with the Android app say", () => {
  const { cases } = JSON.parse(readFileSync(new URL("./fixtures/preceding-account-v1.json", import.meta.url), "utf8"));
  assert.ok(cases.length > 0);
  for (const { name, username } of cases) {
    const field = input("text", { name });
    const pass = input("password");
    const pair = F.pairFields(pass, [field, pass]);
    assert.equal(pair.password, pass, name);
    assert.equal(pair.username, username ? field : null, name);
  }
});

test("an identifier-first page gives its account name; a sign-in form or an empty box gives nothing", () => {
  assert.equal(F.pickUsernameStep([input("email", {}, " bob@example.com ")]), "bob@example.com");
  assert.equal(F.pickUsernameStep([input("email", {}, "")]), "");
  assert.equal(F.pickUsernameStep([input("email", {}, "bob"), input("password", {}, "secret")]), "", "a password form is a capture, not a step");
  assert.equal(F.pickUsernameStep([input("email", {}, "a"), input("email", {}, "b")]), "", "two account boxes are ambiguous");
  assert.equal(F.pickUsernameStep([input("text", { name: "q" }, "search words")]), "");
});

test("code and address fields are read as the vectors shared with the Android app say", () => {
  const { cases } = JSON.parse(readFileSync(new URL("./fixtures/field-roles-v1.json", import.meta.url), "utf8"));
  assert.ok(cases.length > 0);
  const failures = [];
  for (const { name, autocomplete, role } of cases) {
    const attrs = {};
    if (name !== undefined) attrs.name = name;
    if (autocomplete !== undefined) attrs.autocomplete = autocomplete;
    const field = input("", attrs);
    const actual = F.roleOf(field) === "OTP" ? "code" : F.profileRoleOf(field);
    if (actual !== role) failures.push(`${JSON.stringify(attrs)}: expected ${role}, got ${actual}`);
  }
  assert.deepEqual(failures, []);
});

test("with several credential forms, the focused one wins; without focus nothing is chosen", () => {
  const login = {}, signup = {};
  const loginUser = input("email", { form: login });
  const loginPass = input("password", { form: login });
  const signupUser = input("email", { form: signup });
  const signupPass = input("password", { form: signup, autocomplete: "new-password" });
  const fields = [loginUser, loginPass, signupUser, signupPass];
  assert.equal(F.classifyForm(fields), null);
  assert.equal(F.pairFields(loginPass, fields).username, loginUser);
  assert.equal(F.suggestionKind(signupUser, fields), null, "a registration form offers no saved logins");
});

test("registration, change and ambiguous password shapes", () => {
  const registration = [input("email"), input("password", { name: "password" }), input("password", { name: "password_confirmation" })];
  assert.equal(F.classifyForm(registration).kind, "register");
  const change = [input("password", { name: "current_password" }), input("password", { name: "new_password" }), input("password", { name: "confirm_password" })];
  const changed = F.classifyForm(change);
  assert.equal(changed.kind, "change");
  assert.equal(changed.password, change[0]);
  assert.equal(F.suggestionKind(change[1], change), null, "never fill a saved password into a new-password box");
  const ambiguous = [input("email"), input("password", { name: "pw" }), input("password", { autocomplete: "new-password" })];
  assert.equal(F.classifyForm(ambiguous), null);
  assert.deepEqual({ ...F.pairFields(ambiguous[1], ambiguous) }, { username: null, password: null });
});

test("strong passwords: only a sign-up or change form's new-password fields, with their limits", () => {
  const email = input("email");
  const fresh = input("password", { name: "password", maxlength: "20", passwordrules: " required: upper; " });
  const confirm = input("password", { name: "password_confirmation", maxlength: "16", minlength: "10" });
  const signup = [email, fresh, confirm];
  const found = F.newPasswordFields(confirm, signup);
  assert.equal(found.kind, "register");
  assert.equal(found.username, email);
  assert.deepEqual([...found.fresh], [fresh, confirm]);
  assert.deepEqual({ ...found.rules }, { passwordrules: "required: upper;", maxLength: 16, minLength: 10 }, "the strictest limits of both fields");
  assert.equal(F.newPasswordFields(email, signup), null, "the account field is not a new-password field");
  const marked = [input("email"), input("password", { autocomplete: "new-password", maxlength: "abc", minlength: "-3" })];
  assert.deepEqual({ ...F.newPasswordFields(marked[1], marked).rules }, { passwordrules: "", maxLength: 0, minLength: 0 }, "autocomplete=new-password alone; unreadable limits are none");
  const change = [input("password", { name: "current_password" }), input("password", { name: "new_password" }), input("password", { name: "confirm_password" })];
  assert.equal(F.newPasswordFields(change[1], change).kind, "change");
  assert.equal(F.newPasswordFields(change[0], change), null, "never the current password");
  const signin = [input("email"), input("password", { name: "password" })];
  assert.equal(F.newPasswordFields(signin[1], signin), null, "never a sign-in form");
  const ambiguous = [input("email"), input("password", { name: "pw" }), input("password", { autocomplete: "new-password" })];
  assert.equal(F.newPasswordFields(ambiguous[2], ambiguous), null, "nor a form Nuvori can't read");
});

test("one-time-code screens stand alone; a sign-in with a code field is still a sign-in", () => {
  const code = input("text", { autocomplete: "one-time-code" });
  assert.equal(F.classifyForm([code]).kind, "otp");
  assert.equal(F.suggestionKind(code, [code]), null);
  // Username + password + code on one form (autofill.me login-totp): the login fills, the code never does.
  const [user, pass, totp] = [input("email"), input("password"), input("text", { name: "totp" })];
  const mixed = [user, pass, totp];
  const form = F.classifyForm(mixed);
  assert.equal(form.kind, "login");
  assert.equal(form.otp, totp);
  assert.equal(F.suggestionKind(user, mixed), "username");
  assert.equal(F.suggestionKind(totp, mixed), null, "the code field gets no login list");
  assert.deepEqual({ ...F.pairFields(pass, mixed) }, { username: user, password: pass });
  // Two code fields stay ambiguous.
  assert.equal(F.classifyForm([user, pass, totp, input("text", { name: "otp" })]), null);
});

test("'2fa' inside 'fax' is not a code word; fax is not the contact phone", () => {
  const fax = input("text", { name: "22faxphone" });
  assert.equal(F.isCodeField(fax), false);
  assert.equal(F.profileRoleOf(fax), null);
  assert.equal(F.isCodeField(input("text", { name: "2fa_code" })), true);
  assert.equal(F.profileRoleOf(input("text", { name: "20homephon" })), "phone");
  assert.equal(F.cardRoleOf(input("text", { name: "44cc_uname" })), "name");
});

test("address capture ignores a drop-down left on its placeholder", () => {
  const select = (options, selectedIndex, autocomplete) => ({ type: "select-one", tagName: "SELECT", autocomplete,
    getAttribute: (name) => (name === "autocomplete" ? autocomplete : null), options, selectedIndex, get value() { return options[selectedIndex].value; } });
  const fields = [input("text", { autocomplete: "address-line1" }, "1 Main St"), input("text", { autocomplete: "address-level2" }, "Springfield"),
    select([{ value: "", text: "Choose..." }, { value: "CA", text: "California" }], 0, "address-level1"),
    select([{ value: "", text: "Choose..." }, { value: "US", text: "United States" }], 1, "country")];
  const profile = F.pickProfileCapture(fields);
  assert.equal(profile.state, "");
  assert.equal(profile.country, "United States");
});

test("an identifier-first step is recognized only with exactly one account field", () => {
  const user = input("text", { autocomplete: "username" });
  assert.equal(F.suggestionKind(user, [user]), "username-step");
  assert.deepEqual({ ...F.pairFields(user, [user]) }, { username: user, password: null });
  const a = input("email"), b = input("email");
  assert.equal(F.suggestionKind(a, [a, b]), null);
});

test("capture takes matching new passwords, rejects mismatches, and skips a PIN with no account", () => {
  const user = input("email", {}, "synthetic-user");
  const current = input("password", {}, "old-password");
  const fresh = input("password", { autocomplete: "new-password" }, "new-password");
  const confirm = input("password", { autocomplete: "new-password" }, "different");
  assert.equal(F.pickCaptureFields([user, current, fresh, confirm]), null);
  confirm.value = "new-password";
  assert.deepEqual({ ...F.pickCaptureFields([user, current, fresh, confirm]) }, { username: "synthetic-user", password: "new-password", kind: "change" });
  assert.equal(F.pickCaptureFields([input("password", { inputmode: "numeric" }, "1234")]), null);
  const hiddenUser = input("hidden", { autocomplete: "username" }, "first-step-user");
  assert.equal(F.pickCaptureFields([hiddenUser, input("password", {}, "secret")]).username, "first-step-user");
  assert.equal(F.pickCaptureFields([input("email", {}, "u"), input("password", {}, "x".repeat(4097))]), null);
});

test("the dropdown sits under the field, flips above near the bottom, and stays in the viewport", () => {
  const viewport = { width: 400, height: 600 };
  const below = F.placeDropdown({ left: 20, top: 100, bottom: 140, width: 200 }, { height: 150 }, viewport);
  assert.deepEqual({ ...below }, { top: 144, left: 20, width: 280, placement: "below" });
  const above = F.placeDropdown({ left: 20, top: 500, bottom: 540, width: 200 }, { height: 150 }, viewport);
  assert.equal(above.placement, "above");
  assert.equal(above.top, 346);
  const clamped = F.placeDropdown({ left: 300, top: 100, bottom: 140, width: 300 }, { height: 100 }, viewport);
  assert.equal(clamped.left + clamped.width <= viewport.width - 8, true);
  const narrow = F.placeDropdown({ left: 0, top: 10, bottom: 40, width: 300 }, { height: 100 }, { width: 200, height: 300 });
  assert.equal(narrow.width, 184);
  assert.equal(F.boxIsUsable({ left: -500, right: -100, width: 400, height: 30 }, viewport), false);
  assert.equal(F.boxIsUsable({ left: 10, right: 12, width: 2, height: 30 }, viewport), false);
});

test("password-only capture: sign-in, change and sign-up forms with an empty account, never a PIN", () => {
  const lone = input("password", {}, "secret");
  assert.equal(F.pickCaptureFields([lone]), null, "off unless the host supports it");
  assert.deepEqual({ ...F.pickCaptureFields([lone], () => true, { allowPasswordOnly: true }) }, { username: "", password: "secret", kind: "login" });
  assert.equal(F.pickCaptureFields([input("password", { inputmode: "numeric" }, "1234")], () => true, { allowPasswordOnly: true }), null);
  // A password change in a site's settings: the new password, and "change" so the background can name the account.
  const change = [input("password", { name: "current_password" }, "old"), input("password", { name: "new_password" }, "n"), input("password", { name: "confirm_password" }, "n")];
  assert.deepEqual({ ...F.pickCaptureFields(change, () => true, { allowPasswordOnly: true }) }, { username: "", password: "n", kind: "change" });
  assert.equal(F.pickCaptureFields(change), null, "still off unless the host supports it");
  const mismatch = [input("password", { name: "current_password" }, "old"), input("password", { name: "new_password" }, "n"), input("password", { name: "confirm_password" }, "x")];
  assert.equal(F.pickCaptureFields(mismatch, () => true, { allowPasswordOnly: true }), null, "a confirmation that differs is never saved");
  const signup = [input("password", { name: "password" }, "n"), input("password", { name: "password_confirmation" }, "n")];
  assert.deepEqual({ ...F.pickCaptureFields(signup, () => true, { allowPasswordOnly: true }) }, { username: "", password: "n", kind: "register" });
  const named = [input("email", {}, "u@example.com"), input("password", {}, "secret")];
  assert.equal(F.pickCaptureFields(named, () => true, { allowPasswordOnly: true }).username, "u@example.com", "an account field still wins");
});

test("a password field turned into text by a show-password button is still the password", () => {
  const user = input("email", {}, "u@example.com");
  const shown = input("text", { name: "pwd_field" }, "secret");
  assert.equal(F.pickCaptureFields([user, shown]), null, "without the hint the text box is not a password");
  const secret = (field) => field === shown;
  assert.deepEqual({ ...F.pickCaptureFields([user, shown], () => true, { secret }) }, { username: "u@example.com", password: "secret", kind: "login" });
  // A shown new password still pairs with its confirmation.
  const fresh = input("text", { autocomplete: "new-password" }, "n");
  const confirm = input("password", { autocomplete: "new-password" }, "n");
  assert.deepEqual({ ...F.pickCaptureFields([user, fresh, confirm], () => true, { secret: (field) => field === fresh }) },
    { username: "u@example.com", password: "n", kind: "register" });
  assert.equal(F.roleOf(shown), null, "roleOf alone is unchanged");
  assert.equal(F.pickUsernameStep([user, shown], () => true, { secret }), "", "a form with a shown password is not an identifier step");
});

test("button intent: real submits and sign-in words send; show-password toggles and links away never do", () => {
  const sends = [{ tag: "BUTTON", type: "submit" }, { tag: "BUTTON", type: "" }, { tag: "INPUT", type: "submit" }, { tag: "INPUT", type: "image" },
    { tag: "BUTTON", type: "button", text: "Sign in" }, { tag: "BUTTON", type: "button", text: "Log In" }, { tag: "DIV", text: "Continue" },
    { tag: "BUTTON", type: "button", text: "Create account" }, { tag: "BUTTON", type: "button", text: "Change password" },
    { tag: "BUTTON", type: "button", label: "Next" }, { tag: "SPAN", text: "Sign up" }];
  for (const button of sends) assert.equal(F.buttonIntent(button), "submit", JSON.stringify(button));
  const toggles = [{ tag: "BUTTON", type: "button", label: "Show password" }, { tag: "BUTTON", type: "button", text: "Hide" },
    { tag: "BUTTON", type: "button", pressed: "false" }, { tag: "DIV", label: "Toggle password visibility" },
    { tag: "BUTTON", type: "button", text: "Forgot password?" }, { tag: "BUTTON", type: "button", text: "Cancel" }];
  for (const button of toggles) assert.equal(F.buttonIntent(button), "toggle", JSON.stringify(button));
  assert.equal(F.buttonIntent({ tag: "BUTTON", type: "button", text: "" }), null, "an icon with no words is unknown");
  assert.equal(F.buttonIntent({ tag: "BUTTON", type: "button", text: "Terms of use" }), null);
});

// ---------------------------------------------------------------------------
// Cards, addresses and one-time codes

const select = (attrs, options, value = "") => {
  const node = input("select-one", attrs, value);
  node.options = options.map(([optionValue, text]) => ({ value: optionValue, text }));
  node.selectedIndex = Math.max(0, node.options.findIndex((option) => option.value === value));
  return node;
};
const labels = (map) => (node) => map.get(node) || "";

test("card fields: autocomplete, names and labels; security code only beside a card number", () => {
  assert.equal(F.cardRoleOf(input("text", { autocomplete: "cc-number" })), "number");
  assert.equal(F.cardRoleOf(input("text", { autocomplete: "billing cc-exp" })), "exp");
  assert.equal(F.cardRoleOf(input("tel", { name: "cardNumber" })), "number");
  assert.equal(F.cardRoleOf(input("text", { id: "cvc" })), "cvv");
  assert.equal(F.cardRoleOf(input("text", { placeholder: "MM / YY" })), "exp");
  assert.equal(F.cardRoleOf(input("text", { name: "exp-month" }), () => "Expiry month"), "expMonth");
  assert.equal(F.cardRoleOf(input("text", { name: "holder" }), () => "Name on card"), "name");
  assert.equal(F.cardRoleOf(input("text", { name: "coupon_code" })), null);
  const number = input("tel", { name: "card_number" });
  const month = select({ name: "month" }, [["", "Month"], ["01", "01"], ["07", "07"]]);
  const year = select({ name: "year" }, [["", "Year"], ["2029", "2029"]]);
  const code = input("tel", { name: "security_code" });
  const { card } = F.detailFields([number, month, year, code]);
  assert.deepEqual([card.number[0], card.expMonth, card.expYear, card.cvv], [number, month, year, code]);
  assert.equal(F.detailFields([input("text", { name: "month" })]).card.expMonth, null, "no card number, no card");
  assert.equal(F.detailKind(month, [number, month, year, code]), "card");
});

test("address fields need two parts unless the page says so explicitly", () => {
  const name = input("text", { name: "fullName" });
  const street = input("text", {}, "");
  const city = input("text", { name: "city" });
  const pin = input("text", { name: "pincode" });
  const map = new Map([[street, "Street address"]]);
  const options = { labelOf: labels(map) };
  const { profile } = F.detailFields([name, street, city, pin], options);
  assert.deepEqual([profile.name, profile.address1, profile.city, profile.postalCode], [name, street, city, pin]);
  assert.equal(F.detailKind(city, [name, street, city, pin], options), "profile");
  const newsletter = input("email", { name: "newsletter_email" });
  assert.equal(F.detailKind(newsletter, [newsletter]), null, "a lone email box stays quiet");
  const lone = input("text", { autocomplete: "postal-code" });
  assert.equal(F.detailKind(lone, [lone]), "profile");
  assert.equal(F.profileRoleOf(input("text", { name: "username" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "statement_month" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "first_name" })), "given");
});

test("one-time codes: names, labels, and split digit boxes; authenticator wording is strong", () => {
  assert.equal(F.isCodeField(input("text", { autocomplete: "one-time-code" })), true);
  assert.equal(F.isCodeField(input("text", { name: "verification_code" })), true);
  assert.equal(F.isCodeField(input("tel", {}), () => "Enter the 6-digit code from your authenticator app"), true);
  assert.equal(F.isCodeField(input("text", { name: "promo_code" })), false);
  assert.equal(F.isCodeField(input("text", { name: "zip_code" })), false);
  const strong = input("text", { name: "totp" });
  assert.equal(F.detailKind(strong, [strong]), "code");
  const weak = input("text", { name: "verification_code" });
  assert.equal(F.detailKind(weak, [weak]), "code-weak");
  const boxes = Array.from({ length: 6 }, () => input("tel", { maxlength: "1", inputmode: "numeric" }));
  const before = input("text", { name: "other" });
  assert.equal(F.codeBoxes(boxes[2], [before, ...boxes]).length, 6);
  assert.equal(F.codeBoxes(boxes[2], [before, ...boxes.slice(0, 3)]).length, 0, "fewer than four is not a code");
  assert.equal(F.detailKind(boxes[0], boxes), "code-weak");
});

test("card values: Luhn, expiry shapes, select options", () => {
  assert.equal(F.luhn("4111111111111111"), true);
  assert.equal(F.luhn("4111111111111112"), false);
  assert.equal(F.normalizeExpiry("7/2029"), "07/29");
  assert.equal(F.normalizeExpiry("0729"), "07/29");
  assert.equal(F.normalizeExpiry("13/29"), "");
  assert.equal(F.expiryText(input("text", { placeholder: "MM/YY" }), "07/29"), "07/29");
  assert.equal(F.expiryText(input("text", { placeholder: "MM / YYYY" }), "07/29"), "07 / 2029");
  assert.equal(F.expiryText(input("text", { maxlength: "4" }), "07/29"), "0729");
  const months = select({}, [["", "Month"], ["1", "January"], ["7", "July"]]);
  assert.equal(F.optionValue(months, F.monthChoices("07")), "7");
  const named = select({}, [["jan", "Jan"], ["jul", "Jul"]]);
  assert.equal(F.optionValue(named, F.monthChoices("07")), "jul");
  const years = select({}, [["29", "2029"]]);
  assert.equal(F.optionValue(years, F.yearChoices("29")), "29");
  assert.equal(F.optionValue(years, ["2031"]), null);
});

test("captures: a valid card without its code, and an address with a street and city", () => {
  const number = input("tel", { autocomplete: "cc-number" }, "4111 1111 1111 1111");
  const exp = input("text", { autocomplete: "cc-exp" }, "7 / 29");
  const name = input("text", { autocomplete: "cc-name" }, "A Person");
  const cvv = input("text", { autocomplete: "cc-csc" }, "123");
  assert.deepEqual({ ...F.pickCardCapture([number, exp, name, cvv]) }, { number: "4111111111111111", name: "A Person", expiry: "07/29" });
  assert.equal(F.pickCardCapture([input("tel", { autocomplete: "cc-number" }, "4111111111111112")]), null);
  const split = [1, 2, 3, 4].map((part) => input("tel", { name: `card_number_${part}` }, part === 1 ? "4111" : "1111"));
  assert.equal(F.pickCardCapture(split).number, "4111111111111111");

  const street = input("text", { autocomplete: "address-line1" }, "1 Main Road");
  const city = input("text", { autocomplete: "address-level2" }, "Pune");
  const country = select({ autocomplete: "country" }, [["IN", "India"], ["US", "United States"]], "IN");
  const given = input("text", { autocomplete: "given-name" }, "A");
  const family = input("text", { autocomplete: "family-name" }, "Person");
  const address = F.pickProfileCapture([given, family, street, city, country]);
  assert.equal(address.name, "A Person");
  assert.equal(address.country, "India");
  assert.equal(address.city, "Pune");
  assert.equal(F.pickProfileCapture([given, family]), null, "a name alone is not an address");
});

test("detection: an account box named by its words, not only by an exact name, is the username", () => {
  // A two-step sign-in box such as a rental site's "Username/Wizard Number".
  const wizard = input("text", { id: "ident-7f3", placeholder: "Enter your Username/Wizard Number" });
  assert.equal(F.roleOf(wizard), "USERNAME");
  assert.equal(F.suggestionKind(wizard, [wizard]), "username-step");
  assert.equal(F.roleOf(input("text", { name: "ctl00$Main$txtUserName" })), "USERNAME");
  assert.equal(F.roleOf(input("text", { "aria-label": "Member ID" })), "USERNAME");
  assert.equal(F.roleOf(input("text", { placeholder: "Email or phone" })), "USERNAME");
  // An airline's sign-in dialog: "Email or MileagePlus® number".
  assert.equal(F.roleOf(input("text", {}), () => "Email or MileagePlus® number"), "USERNAME");
  assert.equal(F.roleOf(input("text", { placeholder: "Membership number or email" })), "USERNAME");
  // A label the page draws next to the box counts when the caller reads it.
  const labelled = input("text", { id: "f1" });
  assert.equal(F.roleOf(labelled), null);
  assert.equal(F.roleOf(labelled, () => "Customer number"), "USERNAME");
  assert.equal(F.suggestionKind(labelled, [labelled], { labelOf: () => "Customer number" }), "username-step");
});

test("detection: search, code, password and name boxes never become the username by their words", () => {
  assert.equal(F.roleOf(input("text", { placeholder: "Search usernames" })), null);
  assert.equal(F.roleOf(input("text", { "aria-label": "Promo code for member ID" })), null);
  assert.equal(F.roleOf(input("text", { placeholder: "First name" })), null);
  assert.equal(F.roleOf(input("text", { placeholder: "Email or order number" })), null, "order lookup, not an account");
  assert.equal(F.roleOf(input("text", { placeholder: "Email or confirmation number" })), null);
  assert.equal(F.roleOf(input("text", { placeholder: "Order number or email" })), null);
  assert.equal(F.roleOf(input("text", {}), () => "Enter the code shown above"), null);
  assert.equal(F.roleOf(input("text", { placeholder: "Username", autocomplete: "one-time-code" })), "OTP");
  assert.equal(F.roleOf(input("tel", { placeholder: "Username" })), null, "only text and email boxes");
});

test("detection: a travel search box is not an address part", () => {
  assert.equal(F.profileRoleOf(input("text", { placeholder: "Enter a city, zip code or airport", name: "pickupLocation" })), null);
  assert.equal(F.profileRoleOf(input("text", { "aria-label": "Return location city" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "city" })), "city");
  assert.equal(F.profileRoleOf(input("text", { name: "checkout[shipping_address][zip]" })), "postalCode");
});

// ---------------------------------------------------------------------------
// Detection fixes (autofill v2 review: F1-F22, FX-01-FX-14).

test("password purposes count only on a password box: new-password on an address box is not a password (F1)", () => {
  const email = input("email", { name: "email" }, "jane@example.com");
  const address = input("text", { name: "address", autocomplete: "new-password" }, "12 Main St");
  const city = input("text", { name: "city", autocomplete: "new-password" }, "Austin");
  const form = [email, address, city];
  assert.equal(F.roleOf(address), null);
  assert.equal(F.roleOf(input("text", { name: "address", autocomplete: "current-password" })), null);
  assert.equal(F.newPasswordFields(address, form), null, "no strong password on an address box");
  assert.equal(F.pickCaptureFields(form), null, "the street is never saved as a password");
  assert.equal(F.pickCaptureFields(form, () => true, { allowPasswordOnly: true }), null);
  assert.equal(F.profileRoleOf(address), "address1", "its words still make it an address part");
  assert.equal(F.profileRoleOf(city), "city");
  // A revealed new password (WordPress's reset page: type=text, autocomplete=new-password) still counts.
  assert.equal(F.roleOf(input("text", { name: "pass1", autocomplete: "new-password" })), "NEW_PASSWORD");
  assert.equal(F.roleOf(input("text", { id: "f9", autocomplete: "new-password" }), () => "New password"), "NEW_PASSWORD");
  assert.equal(F.roleOf(input("password", { autocomplete: "new-password" })), "NEW_PASSWORD");
});

test("a masked card security code is the card's code, never a sign-in password (F2, FX-03)", () => {
  const number = input("text", { name: "cardNumber" }, "4111111111111111");
  const expiry = input("text", { name: "expiry", placeholder: "MM/YY" }, "07/29");
  const cvv = input("password", { name: "cvv", maxlength: "4" }, "123");
  const form = [number, expiry, cvv];
  assert.equal(F.roleOf(cvv), null);
  assert.equal(F.suggestionKind(cvv, form), null, "no saved logins on the CVV");
  assert.equal(F.pairFields(cvv, form).username, null, "the expiry box never gets an account name");
  assert.equal(F.pickCaptureFields(form), null, "the security code is never saved as a password");
  assert.equal(F.pickCaptureFields(form, () => true, { secret: (field) => field === cvv }), null, "even when it was a password box");
  assert.equal(F.cardRoleOf(cvv), "cvv");
  assert.equal(F.detailFields(form).card.cvv, cvv);
  assert.equal(F.detailKind(cvv, form), "card");
  assert.equal(F.cardRoleOf(input("password", { name: "password" })), null, "a password box is no other card part");
  // "Security code" alone on a masked box: the card's code only beside a card number.
  const holder = input("text", { name: "holder_name" }, "Jane Doe");
  const security = input("password", { name: "security_code", maxlength: "4" }, "123");
  const split = [1, 2, 3, 4].map((part) => input("tel", { name: `card_no_${part}`, maxlength: "4" }, "4111"));
  const card = [...split, holder, security];
  const labelOf = labels(new Map([[split[0], "Card number"], [holder, "Card holder"], [security, "Security code"]]));
  assert.equal(F.suggestionKind(security, card, { labelOf }), null);
  assert.equal(F.suggestionKind(holder, card, { labelOf }), null, "the card holder is never the account");
  assert.equal(F.detailFields(card, { labelOf }).card.cvv, security);
  assert.equal(F.detailKind(security, card, { labelOf }), "card");
  const login = [input("text", { name: "user" }), input("password", { name: "security_code" })];
  assert.equal(F.roleOf(login[1]), "PASSWORD", "without a card number a masked security code may be a sign-in password");
});

test("a second card-number box (loyalty, confirm, ID cards) never splits the payment number (F3)", () => {
  const rewards = input("text", { name: "rewards" });
  const number = input("text", { name: "cardnumber", autocomplete: "cc-number" });
  const labelOf = labels(new Map([[rewards, "Rewards card number"], [number, "Card number"]]));
  assert.deepEqual([...F.detailFields([rewards, number], { labelOf }).card.number], [number]);
  const main = input("text", { name: "cardnumber" });
  const confirm = input("text", { name: "cardnumber_confirm" }, "");
  const twice = labels(new Map([[main, "Card number"], [confirm, "Confirm card number"]]));
  assert.deepEqual([...F.detailFields([main, confirm], { labelOf: twice }).card.number], [main]);
  // ...but the fill still puts the whole number in it: it is listed as the number's confirm box.
  assert.deepEqual([...F.detailFields([main, confirm], { labelOf: twice }).card.confirm], [confirm]);
  assert.deepEqual([...F.detailFields([main, input("text", { name: "cardnumber2" })]).card.confirm], [], "a second number box is no confirm box");
  assert.deepEqual([...F.detailFields([confirm, main], { labelOf: twice }).card.confirm], [], "a confirm box counts only after the number");
  for (const words of ["PAN card number", "Aadhaar card number", "Insurance card number", "Library card number",
    "ID card number", "Membership card number", "Store card number", "Loyalty card number"]) {
    assert.equal(F.cardRoleOf(input("text", { name: "f" }), () => words), null, words);
  }
  // Two number boxes apart, with no digit-group sizes: one number, the first.
  const first = input("text", { name: "card_number" });
  const other = input("text", { name: "card_number_2" });
  const between = input("text", { name: "expiry" });
  assert.deepEqual([...F.detailFields([first, between, other]).card.number], [first]);
  // A real split number still splits: side by side, digit-group sized.
  const groups = [1, 2, 3, 4].map((part) => input("tel", { name: `card_no_${part}`, maxlength: "4" }));
  assert.equal(F.detailFields(groups).card.number.length, 4);
  const amex = [4, 6, 5].map((size, part) => input("tel", { name: `ccnum${part}`, maxlength: String(size) }));
  assert.equal(F.detailFields(amex).card.number.length, 3);
});

test("unknown autocomplete values are ignored, as browsers ignore them (F7)", () => {
  for (const junk of ["nope", "chrome-off", "false", "disabled", "x7f3k", "new-off", "random-string"]) {
    assert.equal(F.roleOf(input("text", { name: "username", autocomplete: junk })), "USERNAME", junk);
    assert.equal(F.profileRoleOf(input("text", { name: "f" }), () => "Postal code"), "postalCode");
    assert.equal(F.profileRoleOf(input("text", { name: "city", autocomplete: junk })), "city", junk);
    assert.equal(F.cardRoleOf(input("text", { name: "cardnumber", autocomplete: junk })), "number", junk);
  }
  const user = input("text", { name: "username", autocomplete: "nope" });
  const pass = input("password", { autocomplete: "nope" });
  assert.equal(F.suggestionKind(user, [user, pass]), "username");
  assert.equal(F.profileRoleOf(input("tel", { autocomplete: "fax tel" })), null, "a fax number is not the contact phone");
  assert.equal(F.profileRoleOf(input("tel", { autocomplete: "work tel" })), "phone");
  assert.equal(F.profileRoleOf(input("email", { autocomplete: "home email" })), "email");
  assert.equal(F.profileRoleOf(input("text", { name: "email", autocomplete: "organization" })), null, "a real purpose still wins");
});

test("labels with accents and other scripts keep their letters (F8)", () => {
  assert.equal(F.cardRoleOf(input("text", { name: "f1" }), () => "Número de tarjeta"), "number");
  assert.equal(F.profileRoleOf(input("text", { name: "f1" }), () => "Teléfono"), "phone");
  assert.equal(F.profileRoleOf(input("text", { name: "f1" }), () => "Straße"), "address1");
  assert.equal(F.profileRoleOf(input("text", { name: "strasse" })), "address1");
  // A label in another script is read (nothing here knows its words yet) and never matches English words by accident.
  for (const label of ["メールアドレス", "用户名", "ईमेल", "Номер телефона"]) {
    assert.equal(F.roleOf(input("text", { name: "f1" }), () => label), null, label);
    assert.equal(F.profileRoleOf(input("text", { name: "f1" }), () => label), null, label);
  }
});

test("confirm and current passwords by more names and by their labels (F9)", () => {
  for (const name of ["cpassword", "repassword", "re_password", "password_check", "pwCheck", "pass_conf", "re_pwd"]) {
    const form = [input("email"), input("password", { name: "password" }), input("password", { name })];
    assert.equal(F.classifyForm(form)?.kind, "register", name);
  }
  const [current, fresh, again] = ["pw0", "pw1", "pw2"].map((name) => input("password", { name }));
  const byLabel = labels(new Map([[current, "Current password"], [fresh, "New password"], [again, "Confirm new password"]]));
  const change = F.classifyForm([current, fresh, again], { labelOf: byLabel });
  assert.equal(change.kind, "change");
  assert.equal(change.password, current);
  const [a, b] = ["pa", "pb"].map((name) => input("password", { name }));
  const confirmLabels = labels(new Map([[a, "Password"], [b, "Repeat password"]]));
  assert.equal(F.classifyForm([input("email"), a, b], { labelOf: confirmLabels }).kind, "register");
  assert.equal(F.classifyForm([input("email"), a, b]), null, "without the labels the shape is unknown");
  assert.equal(F.classifyForm([a], { labelOf: () => "Confirmar contraseña" }).kind, "login", "a lone box asking again is a sign-in");
  assert.equal(F.classifyForm([a], { labelOf: () => "Create a password" }).kind, "register");
  assert.equal(F.classifyForm([a], { labelOf: () => "Enter your password again to continue" }).kind, "login", "a re-sign-in page");
  assert.equal(F.classifyForm([input("email"), input("password", { name: "checkout_password" })]).kind, "login", "\"check\" only beside a password word");
});

test("a card security code is never a one-time code; gate and door codes are none either (F13, FX-08)", () => {
  const number = input("text", { name: "cardNumber" });
  const expiry = input("text", { name: "expiry" });
  const security = input("text", { name: "securityCode" });
  const form = [number, expiry, security];
  assert.equal(F.detailKind(security, form, { labelOf: labels(new Map([[security, "Security code"]])) }), "card");
  assert.equal(F.detailKind(security, [security]), "code-weak", "alone it can still be a sign-in code");
  const gate = input("text", { name: "addr-details-gate-code" });
  assert.equal(F.isCodeField(gate, () => "Security code (gate code)"), false);
  assert.equal(F.isCodeField(input("text", { name: "f" }), () => "Door security code"), false);
  // Microsoft's "otc" box, and a texted code by its wording.
  assert.equal(F.isCodeField(input("tel", { name: "otc", id: "idTxtBx_SAOTCC_OTC", placeholder: "Code" })), true);
  assert.equal(F.isCodeField(input("text", { name: "code" }), () => "Enter the code we texted you"), true);
  assert.equal(F.isCodeField(input("text", { name: "code" }), () => "Enter the code we sent to your email"), true);
  assert.equal(F.isCodeField(input("text", { name: "promo_code" }), () => "Enter the code you received"), false, "a promo box stays one");
});

test("a masked SSN or tax ID is never a sign-in password (F18)", () => {
  const name = input("text", { name: "name" }, "Jane Doe");
  for (const attrs of [{ name: "ssn" }, { name: "tax_id" }, { name: "f2", placeholder: "Social Security number" }, { name: "national_id" }]) {
    const ssn = input("password", attrs, "123456789");
    assert.equal(F.roleOf(ssn), null, JSON.stringify(attrs));
    assert.equal(F.pickCaptureFields([name, ssn], () => true, { allowPasswordOnly: true }), null, JSON.stringify(attrs));
    assert.equal(F.pickCaptureFields([name, ssn], () => true, { allowPasswordOnly: true, secret: (field) => field === ssn }), null, "still none once shown");
  }
  const masked = input("password", { name: "f3" }, "123-45-6789");
  assert.equal(F.pickCaptureFields([name, masked], () => true, { allowPasswordOnly: true }), null, "a number shaped like an SSN");
  const real = input("password", { name: "password" }, "correct horse");
  assert.deepEqual({ ...F.pickCaptureFields([name, real], () => true, { allowPasswordOnly: true }) }, { username: "", password: "correct horse", kind: "login" });
  assert.equal(F.roleOf(input("password", { name: "businessname_pw" })), "PASSWORD", "\"ssn\" only as a word");
});

test("an aside in a label doesn't hide the field or change its part (F19)", () => {
  const cases = [["phone", "Phone (we may message you about your delivery)", "phone"], ["mobile", "Mobile number - we will text you a code", "phone"],
    ["contact", "Email (for order updates and our newsletter)", "email"], ["address", "Address (we can't ship to PO boxes; search by postcode)", "address1"]];
  for (const [name, label, role] of cases) assert.equal(F.profileRoleOf(input("text", { name }), () => label), role, label);
  assert.equal(F.profileRoleOf(input("text", { name: "nl" }), () => "Newsletter email"), null, "the label's own words still count");
  assert.equal(F.profileRoleOf(input("text", { name: "newsletter_email" }), () => "Email (optional)"), null, "and so do the name's");
});

test("a text box whose whole label is Email is an account box, like type=email (F21)", () => {
  const box = input("text", { name: "j_id0:f:t1" });
  assert.equal(F.roleOf(box, () => "Email"), "USERNAME");
  assert.equal(F.suggestionKind(box, [box], { labelOf: () => "E-mail" }), "username-step");
  assert.equal(F.roleOf(box, () => "Email preferences"), null, "only the whole label");
  assert.equal(F.pickUsernameStep([input("text", { name: "j_id0" }, "jane@example.com")], () => true, { labelOf: () => "Email" }), "jane@example.com");
});

test("split code boxes without maxlength: numeric boxes that say digit or are tiny (F22)", () => {
  const numbers = Array.from({ length: 6 }, (_, index) => input("number", { inputmode: "numeric", "aria-label": `Digit ${index + 1}` }));
  assert.equal(F.codeBoxes(numbers[0], numbers).length, 6);
  assert.equal(F.detailKind(numbers[3], numbers), "code-weak");
  const tiny = Array.from({ length: 4 }, () => input("tel", { inputmode: "numeric", size: "1" }));
  assert.equal(F.codeBoxes(tiny[1], tiny).length, 4);
  const plain = Array.from({ length: 6 }, () => input("text", {}));
  assert.equal(F.codeBoxes(plain[0], plain).length, 0, "plain text boxes are no code");
  const wide = Array.from({ length: 4 }, () => input("tel", { inputmode: "numeric", maxlength: "4" }));
  assert.equal(F.codeBoxes(wide[0], wide).length, 0, "digit groups of a card are no code");
});

test("shipping, Rails names, date of birth, remember-me boxes and small word gaps (FX-01, FX-02, FX-04, FX-09, FX-14)", () => {
  assert.equal(F.profileRoleOf(input("text", { name: "shipping[street]" })), "address1");
  assert.equal(F.profileRoleOf(input("text", { name: "shipping_address" })), "address1");
  assert.equal(F.profileRoleOf(input("text", { id: "order_ship_address_attributes_address1" })), "address1");
  assert.equal(F.profileRoleOf(input("text", { name: "ip_address" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "address_instructions" })), null, "delivery instructions are no street");
  assert.equal(F.profileRoleOf(input("text", { name: "user[first_name]" })), "given");
  assert.equal(F.profileRoleOf(input("text", { name: "user[last_name]" })), "family");
  assert.equal(F.profileRoleOf(input("text", { name: "user_signup[country]" })), "country");
  assert.equal(F.profileRoleOf(input("text", { name: "username" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "houseNameNumber" })), "unit");
  assert.equal(F.profileRoleOf(input("text", { name: "street[2]" }), () => "Street Address: Line 3"), "unit");
  assert.equal(F.profileRoleOf(input("text", { name: "addressFinder", placeholder: "Start typing a postcode or address" }), () => "Find your address"), null);
  // A date of birth before the card never takes the card's expiry.
  const birthYear = select({ name: "birth_year", "aria-label": "Year" }, [["", "Year"], ["1990", "1990"]]);
  const number = input("text", { name: "cardnumber", autocomplete: "cc-number" });
  const month = select({ name: "month", "aria-label": "Month" }, [["", "MM"], ["07", "07"]]);
  const year = select({ name: "year", "aria-label": "Year" }, [["", "YYYY"], ["2029", "2029"]]);
  const { card } = F.detailFields([input("email"), birthYear, number, month, year]);
  assert.deepEqual([card.expMonth, card.expYear], [month, year]);
  // BofA: a "Save Online ID" checkbox between the account box and the password.
  const online = input("text", { name: "onlineId1" });
  const save = input("checkbox", { name: "saveMyID" });
  const passcode = input("password", { name: "passcode1" });
  assert.equal(F.pairFields(passcode, [online, save, passcode]).username, online);
});

test("formless page: one account box after the password is never its username (F5)", () => {
  const pass = input("password", { name: "password" });
  const newsletter = input("email", { name: "email", placeholder: "Subscribe" });
  assert.equal(F.pairFields(pass, [pass, newsletter], { groupOf: () => null }).username, null);
  const form = {};
  const inForm = [input("password", { form }), input("email", { form })];
  assert.equal(F.pairFields(inForm[0], inForm).username, inForm[1], "inside a real form it still pairs");
});

test("the commonest fields in Spanish, French, German, Portuguese and Italian", () => {
  const roleBy = (label, type = "text") => {
    const field = input(type, { name: "f1" });
    const labelOf = () => label;
    return F.roleOf(field, labelOf) === "USERNAME" ? "USERNAME" : F.cardRoleOf(field, labelOf) || F.profileRoleOf(field, labelOf);
  };
  const cases = {
    USERNAME: ["Usuario", "Nombre de usuario", "Identifiant", "Nom d'utilisateur", "Benutzername", "Nome de usuário", "Utilizador", "Nome utente",
      "Correo electrónico", "Courriel", "Adresse e-mail", "E-Mail-Adresse", "Posta elettronica"],
    phone: ["Teléfono", "Número de móvil", "Téléphone", "Telefonnummer", "Handynummer", "Telefone", "Celular", "Telefono", "Cellulare"],
    postalCode: ["Código postal", "Code postal", "Postleitzahl", "PLZ", "CEP", "CAP", "Codice postale"],
    city: ["Ciudad", "Localidad", "Ville", "Stadt", "Ort", "Cidade", "Città", "Comune"],
    address1: ["Dirección", "Calle", "Adresse", "Rue", "Straße", "Endereço", "Logradouro", "Indirizzo"],
    number: ["Número de tarjeta", "Numéro de carte", "Kartennummer", "Número do cartão", "Numero della carta"],
    exp: ["Fecha de vencimiento", "Fecha de caducidad", "Date d'expiration", "Ablaufdatum", "Gültig bis", "Validade", "Data di scadenza"],
    cvv: ["Cryptogramme visuel", "Kartenprüfnummer", "CVV", "Código CVC"],
  };
  for (const [role, words] of Object.entries(cases)) for (const words1 of words) assert.equal(roleBy(words1), role, words1);
  // A password box's words in these languages never make it an account box.
  for (const words of ["Contraseña", "Mot de passe", "Passwort", "Kennwort", "Senha"]) assert.equal(F.isUsernameField(input("text", { name: "f" }), () => words), false, words);
  // "Security code" in these languages counts beside a card number.
  const number = input("text", { name: "kartennummer" });
  const code = input("text", { name: "f2" });
  assert.equal(F.detailFields([number, code], { labelOf: (node) => (node === code ? "Código de seguridad" : "") }).card.cvv, code);
  // Accented words that only look alike stay apart.
  assert.equal(roleBy("Estado civil"), null, "marital status is no region");
  assert.equal(roleBy("Best time to call evenings"), null);
});

// ---------------------------------------------------------------------------
// Fitting values to fields (fill)

const profilesContext = vm.createContext({ URL, Intl });
vm.runInContext(readFileSync(new URL("./profiles.js", import.meta.url), "utf8"), profilesContext);
const keyOf = profilesContext.NuvoriProfiles.keyOf;
const selectOf = (options, attrs = {}) => {
  const node = input("select-one", attrs);
  node.options = options.map(([value, text]) => ({ value, text }));
  return node;
};

test("expiry text takes the shape the field asks for: MM/YY, MMYY, MM/YYYY, MMYYYY, MM / YY and type=month", () => {
  const cases = [
    [{}, "07/28"],
    [{ placeholder: "MM/YY" }, "07/28"],
    [{ placeholder: "MM / YY", maxlength: "7" }, "07 / 28"],
    [{ placeholder: "MMYY" }, "0728"],
    [{ maxlength: "4" }, "0728"],
    [{ maxlength: "5" }, "07/28"],
    [{ maxlength: "6" }, "072028"],
    [{ maxlength: "6", placeholder: "MMYYYY" }, "072028"],
    [{ maxlength: "7" }, "07/2028"],
    [{ placeholder: "MM/YYYY" }, "07/2028"],
    [{ placeholder: "MM/YYYY", maxlength: "5" }, "07/28"],
    [{ maxlength: "3" }, ""],
  ];
  for (const [attrs, expected] of cases) assert.equal(F.expiryText(input("text", attrs), "07/28"), expected, JSON.stringify(attrs));
  assert.equal(F.expiryText(input("month"), "07/28"), "2028-07");
});

test("month options are read by name, by the number the text starts with, then by value; a 0-11 list gets one less", () => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const zeroBased = selectOf([["", "Month"], ...names.map((name, index) => [String(index), name])]);
  assert.equal(F.monthOption(zeroBased, "07"), "6");
  const numberedText = selectOf([["", "Month"], ["m7", "07 (Jul)"], ["m8", "08 (Aug)"]]);
  assert.equal(F.monthOption(numberedText, "07"), "m7");
  const plain = selectOf([["", "MM"], ...Array.from({ length: 12 }, (_, index) => { const mm = String(index + 1).padStart(2, "0"); return [mm, mm]; })]);
  assert.equal(F.monthOption(plain, "07"), "07");
  const zeroBasedNumbers = selectOf([["", "Month"], ...names.map((_, index) => [String(index), String(index + 1)])]);
  assert.equal(F.monthOption(zeroBasedNumbers, "07"), "6", "the text 7 is July even when its value is 6");
  assert.equal(F.monthOption(selectOf([["9", "Sept"]]), "09"), "9");
  assert.equal(F.monthOption(selectOf([["", "Month"]]), "07"), null);
});

test("an expiry year text field gets YY when it is 2 long or asks for YY, else YYYY", () => {
  assert.equal(F.yearText(input("text", { maxlength: "2" }), "28"), "28");
  assert.equal(F.yearText(input("text", { placeholder: "YY" }), "28"), "28");
  assert.equal(F.yearText(input("text", {}), "28", () => "Year (YY)"), "28");
  assert.equal(F.yearText(input("text", { placeholder: "YYYY" }), "28"), "2028");
  assert.equal(F.yearText(input("text", {}), "28"), "2028");
  assert.equal(F.yearText(input("text", { maxlength: "3" }), "28"), "");
});

test("country and state options match by name or code through the address keys, only when one option fits", () => {
  const countries = selectOf([["", "Choose"], ["CA", "Canada"], ["US", "United States of America"]]);
  assert.equal(F.matchOption(countries, "country", "United States", keyOf), "US");
  assert.equal(F.matchOption(selectOf([["", "Choose"], ["USA", "USA"]]), "country", "US", keyOf), "USA");
  assert.equal(F.matchOption(selectOf([["", "Choose"], ["43", "Texas"], ["44", "Utah"]]), "state", "TX", keyOf), "43");
  assert.equal(F.matchOption(selectOf([["", "Choose"], ["TX", "Texas"]]), "state", "Texas", keyOf), "TX");
  assert.equal(F.matchOption(selectOf([["1", "Texas"], ["2", "TEXAS"]]), "state", "TX", keyOf), null, "two options fit: none is chosen");
  assert.equal(F.matchOption(countries, "city", "Canada", keyOf), "CA", "an exact match works for any part");
  assert.equal(F.matchOption(selectOf([["x", "Austin"]]), "city", "austin tx", keyOf), null);
});

test("phone and postcode values are fitted to the field, and a value that can't fit is refused", () => {
  assert.equal(F.fitValue(input("tel", { maxlength: "10" }), "phone", "+1 (512) 555-0100"), "5125550100");
  assert.equal(F.fitValue(input("number"), "phone", "+1 (512) 555-0100"), "5125550100");
  assert.equal(F.fitValue(input("tel"), "phone", "+1 (512) 555-0100"), "+1 (512) 555-0100", "a field that holds it keeps the format");
  assert.equal(F.fitValue(input("tel", { maxlength: "8" }), "phone", "+1 (512) 555-0100"), null);
  assert.equal(F.fitValue(input("text", { maxlength: "5" }), "postalCode", "78701-1234"), "78701");
  assert.equal(F.fitValue(input("text", { maxlength: "9" }), "postalCode", "78701-1234"), "787011234");
  assert.equal(F.fitValue(input("number"), "postalCode", "78701-1234"), "78701");
  assert.equal(F.fitValue(input("text", { maxlength: "7" }), "postalCode", "SW1A 1AA"), "SW1A1AA");
  assert.equal(F.fitValue(input("text", { maxlength: "5" }), "postalCode", "SW1A 1AA"), null);
  assert.equal(F.fitValue(input("number"), "city", "Austin"), null, "never a word in type=number");
  assert.equal(F.fitValue(input("text", { maxlength: "4" }), "city", "Austin"), null, "never longer than maxlength");
  assert.equal(F.fitValue(input("text"), "city", "Austin"), "Austin");
});

test("split boxes take a value when their lengths add up, and stop at a box for another part", () => {
  const first = input("tel", { maxlength: "3", name: "phone1" });
  const second = input("tel", { maxlength: "3", name: "phone2" });
  const third = input("tel", { maxlength: "4", name: "phone3" });
  const zip = input("text", { maxlength: "5", name: "zip" });
  assert.deepEqual([...F.splitBoxes(first, [first, second, third, zip], 10, "phone")].map((box) => box.getAttribute("name")), ["phone1", "phone2", "phone3"]);
  assert.deepEqual([...F.splitDigits("5125550100", [3, 3, 4])], ["512", "555", "0100"]);
  assert.equal(F.splitDigits("512555010", [3, 3, 4]), null);
  const zip5 = input("text", { maxlength: "5", autocomplete: "postal-code" });
  const tel4 = input("tel", { maxlength: "4" });
  assert.equal(F.splitBoxes(zip5, [zip5, tel4], 9, "postalCode").length, 0, "a phone box is not the ZIP's +4");
  const plus4 = input("text", { maxlength: "4" });
  assert.equal(F.splitBoxes(zip5, [zip5, plus4], 9, "postalCode").length, 2);
});

test("autocomplete sections, cardholder name parts and confirm boxes are told apart", () => {
  assert.equal(F.sectionToken(input("text", { autocomplete: "billing address-line1" })), "billing");
  assert.equal(F.sectionToken(input("text", { autocomplete: "section-a shipping postal-code" })), "section-a shipping");
  assert.equal(F.sectionToken(input("text", { autocomplete: "postal-code" })), "");
  assert.equal(F.cardNamePart(input("text", { autocomplete: "cc-given-name" })), "given");
  assert.equal(F.cardNamePart(input("text", { autocomplete: "cc-family-name" })), "family");
  assert.equal(F.cardNamePart(input("text", { autocomplete: "cc-name" })), "");
  assert.equal(F.isConfirmField(input("text", { name: "card_number_confirm" })), true);
  assert.equal(F.isConfirmField(input("text", {}), () => "Re-enter card number"), true);
  assert.equal(F.isConfirmField(input("text", { name: "cardnumber" })), false);
});

test("a month picker is the card's expiry by cc-exp or its words, never a birth month", () => {
  assert.equal(F.cardRoleOf(input("month", { autocomplete: "cc-exp" })), "exp");
  assert.equal(F.cardRoleOf(input("month", { name: "card_expiry" })), "exp");
  assert.equal(F.cardRoleOf(input("month", { name: "birth_month" })), null);
  assert.equal(F.cardRoleOf(input("month", { autocomplete: "bday" })), null);
  const number = input("text", { autocomplete: "cc-number" }, "4111111111111111");
  const exp = input("month", { autocomplete: "cc-exp" }, "2029-07");
  assert.equal(F.pickCardCapture([number, exp]).expiry, "07/29");
});

test("an address form's Confirm email box is listed after the email, a second plain email is not", () => {
  const email = input("email", { name: "email" });
  const again = input("email", { name: "email_confirmation" });
  const other = input("email", { name: "work_email" });
  assert.deepEqual([...F.detailFields([input("text", { autocomplete: "name" }), email, again, other]).emailConfirm], [again]);
  assert.deepEqual([...F.detailFields([again, email]).emailConfirm], [], "only after the email box");
});

test("birth date fields: autocomplete, words, a date input, and drop-downs told apart by their entries", () => {
  assert.equal(F.profileRoleOf(input("text", { autocomplete: "bday" })), "birthDate");
  assert.equal(F.profileRoleOf(input("text", { autocomplete: "bday-month" })), "birthMonth");
  assert.equal(F.profileRoleOf(input("date", { name: "dob" })), "birthDate");
  assert.equal(F.profileRoleOf(input("date", { name: "arrival" })), null, "a date input is only ever a birth date");
  assert.equal(F.profileRoleOf(input("date", { autocomplete: "email" })), null);
  assert.equal(F.profileRoleOf(input("text", { name: "birthDate", placeholder: "MM-DD-YYYY" })), "birthDate");
  assert.equal(F.profileRoleOf(input("text", { id: "date-of-birth" })), "birthDate");
  assert.equal(F.profileRoleOf(input("text", { name: "dob_year", maxlength: "4" })), "birthYear");
  const months = [["", "Month"], ...["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    .map((name, index) => [String(index + 1), name])];
  const days = [["", "Day"], ...Array.from({ length: 31 }, (_, index) => [String(index + 1), String(index + 1)])];
  const years = [["", "Year"], ...Array.from({ length: 100 }, (_, index) => [String(2010 - index), String(2010 - index)])];
  // Macy's: "Birth Month*" and "Birth Day*" read "birthmonth" and "birthday" once normalized.
  assert.equal(F.profileRoleOf(select({ name: "birthMonth" }, months)), "birthMonth");
  assert.equal(F.profileRoleOf(select({ name: "birthday" }, days)), "birthDay", "the entries say day, not the whole date");
  assert.equal(F.profileRoleOf(select({ name: "bday" }, years)), "birthYear");
  assert.equal(F.profileRoleOf(select({ name: "birthday" }, [["", "Choose"], ["a", "Yes"], ["b", "No"]])), null);
  assert.equal(F.profileRoleOf(input("text", { name: "statement_month" })), null, "month alone is not a birth date");
});

test("a birth date follows the field's own pattern, a date input, or the language", () => {
  const iso = "1990-07-04";
  assert.equal(F.birthDateText(input("text", { placeholder: "MM-DD-YYYY" }), iso), "07-04-1990");
  assert.equal(F.birthDateText(input("text", { placeholder: "dd/mm/yyyy" }), iso), "04/07/1990");
  assert.equal(F.birthDateText(input("text", { placeholder: "YYYY.MM.DD" }), iso), "1990.07.04");
  assert.equal(F.birthDateText(input("text", { placeholder: "MMDDYYYY" }), iso), "07041990");
  assert.equal(F.birthDateText(input("text", { placeholder: "M/D/YY" }), iso), "7/4/90");
  assert.equal(F.birthDateText(input("text"), iso, { hintOf: () => "Format: MM-DD-YYYY" }), "07-04-1990", "help text under the field");
  assert.equal(F.birthDateText(input("date", { placeholder: "dd/mm/yyyy" }), iso), "1990-07-04");
  assert.equal(F.birthDateText(input("text"), iso, { locale: "en-US" }), "07/04/1990");
  assert.equal(F.birthDateText(input("text"), iso, { locale: "en-GB" }), "04/07/1990");
  assert.equal(F.birthDateText(input("text"), iso, { locale: "ja-JP" }), "1990-07-04");
  assert.equal(F.birthDateText(input("text", { placeholder: "mm/mm/yyyy" }), iso, { locale: "en-US" }), "07/04/1990", "a broken pattern is ignored");
  assert.equal(F.birthDateText(input("text"), "July 4"), "", "only a stored date fills");
  assert.deepEqual([...F.birthChoices("birthDay", iso, input("text"))], ["04", "4"]);
  assert.equal(F.birthChoices("birthMonth", iso, input("text"))[0], "07");
  assert.ok(F.birthChoices("birthMonth", iso, input("text")).includes("july"));
  assert.equal(F.birthChoices("birthYear", iso, input("text", { maxlength: "2" }))[0], "90");
  assert.equal(F.birthChoices("birthYear", iso, input("text"))[0], "1990");
  const months = select({ name: "birthMonth" }, [["", "Month"], ["7", "July"], ["8", "August"]]);
  assert.equal(F.optionValue(months, F.birthChoices("birthMonth", iso, months)), "7");
});

test("a birth date counts as an address part: a sign-up with names and a birth date gets the list", () => {
  const given = input("text", { autocomplete: "given-name" });
  const born = input("text", { autocomplete: "bday", placeholder: "MM-DD-YYYY" });
  const { profile } = F.detailFields([given, born]);
  assert.equal(profile.birthDate, born);
  assert.equal(F.detailKind(born, [given, born]), "profile");
});
