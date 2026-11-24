import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Webhook } from "lucide-react";
import { LoginSchema, RegisterSchema } from "@webhooklab/shared";
import { InlineError } from "../components/states";
import { Button, Field, Input } from "../components/ui";
import { useSession } from "../context/session";
import { ApiError, errorMessage } from "../lib/api";
import { issuesToFieldErrors } from "../lib/format";

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,var(--color-zinc-900),var(--color-zinc-950)_60%)] px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2.5">
          <div className="grid size-9 place-items-center rounded-lg border border-zinc-800 bg-zinc-900 text-emerald-400">
            <Webhook className="size-5" />
          </div>
          <span className="font-mono text-sm font-semibold tracking-tight text-zinc-100">webhooklab</span>
        </div>
        <h1 className="text-xl font-semibold text-zinc-100">{title}</h1>
        <p className="mt-1 text-sm text-zinc-500">{subtitle}</p>
        <div className="mt-6 rounded-lg border border-zinc-800 bg-zinc-900/40 p-5">{children}</div>
        <p className="mt-4 text-center text-sm text-zinc-500">{footer}</p>
      </div>
    </div>
  );
}

function useAfterAuth() {
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";
  return () => navigate(from, { replace: true });
}

export function LoginPage() {
  const { login } = useSession();
  const done = useAfterAuth();
  const [form, setForm] = useState({ email: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);
    const parsed = LoginSchema.safeParse(form);
    if (!parsed.success) return setErrors(issuesToFieldErrors(parsed.error.issues));
    setErrors({});
    setLoading(true);
    try {
      await login(parsed.data);
      done();
    } catch (err) {
      setFormError(err instanceof ApiError && err.code === "RATE_LIMITED" ? "Too many attempts. Wait a minute and try again." : errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Sign in"
      subtitle="Inspect, deliver and replay webhooks."
      footer={
        <>
          No account?{" "}
          <Link to="/register" className="text-zinc-200 underline-offset-4 hover:underline">
            Create one
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {formError && <InlineError>{formError}</InlineError>}
        <Field label="Email" error={errors.email} htmlFor="email">
          <Input id="email" type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Password" error={errors.password} htmlFor="password">
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={loading}>
          Sign in
        </Button>
      </form>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register } = useSession();
  const done = useAfterAuth();
  const [form, setForm] = useState({ email: "", password: "", workspaceName: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);
    const parsed = RegisterSchema.safeParse({ ...form, workspaceName: form.workspaceName.trim() || undefined });
    if (!parsed.success) return setErrors(issuesToFieldErrors(parsed.error.issues));
    setErrors({});
    setLoading(true);
    try {
      await register(parsed.data);
      done();
    } catch (err) {
      if (err instanceof ApiError && err.code === "EMAIL_TAKEN") setErrors({ email: err.message });
      else if (err instanceof ApiError && err.code === "VALIDATION_ERROR") setErrors(err.fieldErrors());
      else setFormError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Create your account"
      subtitle="You'll get a workspace to start capturing webhooks."
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" className="text-zinc-200 underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {formError && <InlineError>{formError}</InlineError>}
        <Field label="Email" error={errors.email} htmlFor="email">
          <Input id="email" type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Password" error={errors.password} hint="At least 8 characters." htmlFor="password">
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </Field>
        <Field label="Workspace name (optional)" error={errors.workspaceName} htmlFor="workspaceName">
          <Input id="workspaceName" value={form.workspaceName} placeholder="My team" onChange={(e) => setForm({ ...form, workspaceName: e.target.value })} />
        </Field>
        <Button type="submit" variant="primary" className="w-full" loading={loading}>
          Create account
        </Button>
      </form>
    </AuthShell>
  );
}
