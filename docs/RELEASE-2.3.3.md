# Nuvori 2.3.3

Windows version 2.3.3. Browser extension version 0.8.1. Pairs with Android 2.3.6 (version code 77).

## Saving logins in the browser extension

The extension now asks to save in these cases, where it stayed quiet before:

- **A sign-in button that is not a real submit button.** Many sites use `type="button"` or a styled `<div>` and sign in from script. A click on a button that says "Sign in", "Log in", "Continue", "Next", "Create account" or similar now counts. "Show password", "Forgot password?" and "Cancel" never do.
- **A submit button whose click the page cancels**, to sign in from script.
- **Enter in a form that never sends itself**, for example a form with two fields and no submit button. An invalid form is skipped.
- **A password shown with the eye button.** The field is then a text field, but it is still saved as the password.
- **A password change in a site's settings** with no account field. When exactly one login is saved for that site, the card offers to update it. Otherwise the card asks for the account.
- **A "set your password" step** with no account field. The card asks for the account.

Each submit still needs a real key press or click, and the same login is never captured twice in one gesture.

## Matching saved logins

- **An e-mail address typed in another case is the same account.** "Alice@Example.com" with the saved password is "already saved", not a second login. With a new password, the card offers to update the saved login. Other usernames keep their case. Android 2.3.6 uses the same rule.

## Sign-in reminders

- **A logo instead of words.** In the login list on a page, in the reminder card and in the toolbar popup, a remembered sign-in shows as the provider's logo with a small green sign-in arrow on its corner, then the account. "Last time:" is gone. The same mark is on a login's **Also signs in with** list in the app. Screen readers still hear the full sentence.

## Checks

- **Extension tests:** 219 pass (node --test), including 9 new tests for the save triggers above, the change-form account and the badged mark.
- **Rust tests:** 553 of 554 pass (5 ignored). The new case test passes. `named_pipe_releases_only_one_selected_password_and_locks` fails only while an installed Nuvori is running, because it holds the browser pipe.
- **Windows UI:** `tsc` passes, and 118 lib tests pass.
