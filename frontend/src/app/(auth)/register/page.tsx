'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import * as z from 'zod';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { InlineAlert } from '@/components/shared/inline-alert';
import { plainErrorMessage } from '@/lib/plain-error';
import { apiClient } from '@/lib/api-client';
import { authStorage } from '@/lib/auth-storage';

// One name field. The server takes one fullName (2-150 letters),
// so no split is needed and one-word names are fine.
const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, { message: 'Please enter your name' })
    .max(150, { message: 'Name is too long' }),
  email: z.string().email({ message: 'Please enter a valid email address' }),
  password: z.string().min(8, { message: 'Password must be at least 8 characters' }),
});

type RegisterFormValues = z.infer<typeof registerSchema>;

const PLAN_LABELS: Record<string, string> = {
  starter: 'Starter',
  growth: 'Growth',
  partner: 'Partner / Scale',
};

export default function RegisterPage() {
  const router = useRouter();
  const [isLoading, setIsLoading] = React.useState(false);
  // Error that stays on screen (a toast alone disappears too fast).
  const [formError, setFormError] = React.useState<string | null>(null);
  const [selectedPlan, setSelectedPlan] = React.useState<string | null>(null);
  const [showPassword, setShowPassword] = React.useState(false);

  React.useEffect(() => {
    const plan = new URLSearchParams(window.location.search).get('plan');
    if (plan && PLAN_LABELS[plan]) setSelectedPlan(PLAN_LABELS[plan]);
  }, []);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      fullName: '',
      email: '',
      password: '',
    },
  });

  async function onSubmit(data: RegisterFormValues) {
    setIsLoading(true);
    setFormError(null);

    try {
      const res = await apiClient.post<{
        data: {
          user: { id: string; email: string; fullName: string };
          tokens: { accessToken: string; refreshToken: string };
        };
      }>('/auth/register', {
        email: data.email,
        password: data.password,
        fullName: data.fullName.trim().replace(/\s+/g, ' '),
      });

      authStorage.setAuthSession(res.data.tokens, res.data.user);
      router.push('/setup');
    } catch (err: unknown) {
      // Toast is extra only. The inline error below stays on screen.
      setFormError(plainErrorMessage(err, 'register'));
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-center gap-2 text-center">
        <Link
          href="/"
          aria-label="Go to home"
          title="Go to Home"
          className="transition-transform hover:scale-105 cursor-pointer"
        >
          <BrandLogo size={48} className="rounded-xl shadow-md border-cyan-500/30" priority />
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Create an account</h1>
        <p className="text-sm text-muted-foreground">Enter your information to get started</p>
        {selectedPlan && (
          <p className="text-sm text-muted-foreground">
            Selected plan: <span className="font-medium text-foreground">{selectedPlan}</span> —
            early access, no card charged today.
          </p>
        )}
      </div>

      <Card>
        <CardContent className="pt-6">
          <form
            noValidate
            onSubmit={handleSubmit(onSubmit)}
            onChange={() => formError && setFormError(null)}
            className="space-y-4"
          >
            <div className="space-y-2">
              <Label htmlFor="fullName">Your name</Label>
              <Input
                id="fullName"
                autoComplete="name"
                placeholder="Your full name"
                disabled={isLoading}
                {...register('fullName')}
              />
              {errors.fullName && (
                <p className="text-sm text-destructive font-medium">{errors.fullName.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="m@example.com"
                disabled={isLoading}
                {...register('email')}
              />
              {errors.email && (
                <p className="text-sm text-destructive font-medium">{errors.email.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  className="pr-12"
                  disabled={isLoading}
                  {...register('password')}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-0 top-0 flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-5 w-5" aria-hidden="true" />
                  )}
                </button>
              </div>
              {errors.password && (
                <p className="text-sm text-destructive font-medium">{errors.password.message}</p>
              )}
            </div>

            {formError && <InlineAlert variant="error" message={formError} />}

            <Button type="submit" size="lg" className="w-full" disabled={isLoading}>
              {isLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Creating account...
                </>
              ) : (
                'Sign up'
              )}
            </Button>
          </form>
        </CardContent>
        <CardFooter className="flex flex-col gap-4 text-center text-sm">
          <div className="text-xs text-muted-foreground">
            By creating an account, you agree to our{' '}
            <Link href="/terms" className="inline-flex min-h-11 items-center text-primary hover:underline underline-offset-4">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link href="/privacy" className="inline-flex min-h-11 items-center text-primary hover:underline underline-offset-4">
              Privacy Policy
            </Link>
            .
          </div>
          <div className="text-muted-foreground">
            Already have an account?{' '}
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center text-primary font-medium hover:underline underline-offset-4"
            >
              Sign in
            </Link>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}
