import { Loader2 as LoaderCircle } from "@/components/startup-icons";
import type { FormEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";

type OtpVerificationFormProps = {
  busy: boolean;
  emailLabel: string;
  otp: string;
  pending: boolean;
  resendDisabled?: boolean;
  resendPending?: boolean;
  submitLabel?: string;
  onChange: (value: string) => void;
  onResend: () => void;
  onSignInAnotherWay?: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

export function OtpVerificationForm({
  busy,
  emailLabel,
  otp,
  pending,
  resendDisabled,
  resendPending,
  submitLabel = "Continue",
  onChange,
  onResend,
  onSignInAnotherWay,
  onSubmit,
}: OtpVerificationFormProps) {
  return (
    <form
      className="flex w-full max-w-auth flex-col items-center gap-6"
      onSubmit={onSubmit}
    >
      <div className="space-y-2 text-center">
        <h1 className="text-lg font-semibold tracking-tight">
          Verify your login
        </h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          Enter the verification code we sent to your email address (
          {emailLabel}).
        </p>
      </div>

      <InputOTP
        autoFocus
        disabled={pending}
        maxLength={6}
        onChange={onChange}
        value={otp}
      >
        <InputOTPGroup>
          {Array.from({ length: 6 }, (_, index) => (
            <InputOTPSlot
              className="size-10 font-mono text-lg"
              index={index}
              key={index}
            />
          ))}
        </InputOTPGroup>
      </InputOTP>

      <footer className="flex w-full flex-col gap-3">
        <Button
          className="w-full"
          disabled={busy || otp.length !== 6}
          type="submit"
        >
          {submitLabel}
          {pending ? (
            <LoaderCircle data-icon="inline-end" className="ml-1 size-4 animate-spin" />
          ) : null}
        </Button>
        <Button
          className="w-full"
          disabled={busy || resendDisabled}
          onClick={onResend}
          type="button"
          variant="ghost"
        >
          Resend code
          {resendPending ? (
            <LoaderCircle data-icon="inline-end" className="ml-1 size-4 animate-spin" />
          ) : null}
        </Button>
        {onSignInAnotherWay ? (
          <Button
            className="w-full"
            disabled={busy}
            onClick={onSignInAnotherWay}
            type="button"
            variant="ghost"
          >
            Sign in another way
          </Button>
        ) : null}
      </footer>
    </form>
  );
}
