import type { ReactNode } from 'react';

export const INPUT_CLASS =
  'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500';

export const INPUT_ERROR_CLASS =
  'mt-1 block w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-rose-500 focus:ring-2 focus:ring-rose-500/20 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500';

export function getInputClass(hasError?: boolean): string {
  return hasError ? INPUT_ERROR_CLASS : INPUT_CLASS;
}

export function FormLabel({
  htmlFor,
  children,
  required = false,
  optional = false,
}: {
  htmlFor: string;
  children: ReactNode;
  required?: boolean;
  optional?: boolean;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="block text-xs font-medium text-slate-700"
    >
      {children}
      {required && (
        <span aria-hidden="true" className="ml-0.5 text-rose-600">
          *
        </span>
      )}
      {optional && (
        <span className="ml-1 font-normal text-slate-400">(Optional)</span>
      )}
    </label>
  );
}
