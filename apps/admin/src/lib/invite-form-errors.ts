/** Client-side check of the staff invite form, with messages in the page language (the browser's own bubble is always English). */
export function inviteFormErrors(
  form: { email: string; firstName: string; lastName: string },
  msg: { required: string; emailInvalid: string }
): Record<string, string> {
  const out: Record<string, string> = {};
  const email = form.email.trim();
  if (!email) out.email = msg.required;
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) out.email = msg.emailInvalid;
  if (!form.firstName.trim()) out.firstName = msg.required;
  if (!form.lastName.trim()) out.lastName = msg.required;
  return out;
}
