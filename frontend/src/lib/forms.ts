import { useState } from 'react';
import * as z from 'zod/mini';

const required = (message: string) =>
  z.string().check(z.trim(), z.minLength(1, message));
const password = z
  .string()
  .check(
    z.refine(
      (value) => Array.from(value).length >= 6,
      'Password must be at least 6 characters.',
    ),
  );

export const resetSchema = z.object({
  token: required('Enter your reset token.'),
  newPassword: password,
  confirmPassword: z.string(),
}).check(z.refine(data => data.newPassword === data.confirmPassword, {
  path: ['confirmPassword'], message: 'Passwords do not match.',
}));

export const loginSchema = z.object({
  userId: required('Please enter your username or email address.'),
  password,
});
export const registerSchema = z
  .object({
    displayName: z.string().check(
      z.trim(),
      z.refine(
        (value) => Array.from(value).length >= 3,
        'Display name must be at least 3 characters.',
      ),
    ),
    username: required('Please enter a username.'),
    email: z.pipe(
      z.string().check(z.trim(), z.toLowerCase()),
      z.email('Please enter a valid email address.'),
    ),
    password,
    confirmPassword: z
      .string()
      .check(z.minLength(1, 'Please confirm your password.')),
  })
  .check(
    z.refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: 'Passwords do not match.',
    }),
  );
export const workspaceSchema = z.object({
  name: required('Please enter a workspace name.'),
  workspaceType: z.enum(['TEAM', 'PERSONAL']),
});

export function useFormValidation<T extends Record<string, string>>(
  schema: z.ZodMiniType<T>,
  values: T,
) {
  const [attempted, setAttempted] = useState(false);
  const result = attempted ? schema.safeParse(values) : undefined;
  const errors: Partial<Record<keyof T, string>> = {};
  for (const issue of result?.error?.issues ?? []) {
    errors[issue.path[0] as keyof T] ??= issue.message;
  }

  function validate(form: HTMLFormElement) {
    setAttempted(true);
    const parsed = result ?? schema.safeParse(values);
    if (parsed.success) return parsed.data;
    const first = form.elements.namedItem(
      String(parsed.error.issues[0].path[0]),
    );
    if (first instanceof HTMLElement) first.focus();
  }

  return { errors, validate, resetValidation: () => setAttempted(false) };
}
