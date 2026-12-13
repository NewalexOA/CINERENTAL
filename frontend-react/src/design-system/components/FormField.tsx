import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

interface FieldAriaProps {
  id?: string;
  required?: boolean;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

interface FormFieldProps {
  label: string;
  children: ReactElement;
  description?: ReactNode;
  error?: string;
  required?: boolean;
  id?: string;
  className?: string;
}

export function FormField({
  label,
  children,
  description,
  error,
  required = false,
  id,
  className,
}: FormFieldProps) {
  const generatedId = useId();
  const childProps = children.props as FieldAriaProps;
  const fieldId = id ?? childProps.id ?? generatedId;

  const showDescription = Boolean(description) && !error;
  const descriptionId = showDescription ? `${fieldId}-description` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy =
    [childProps['aria-describedby'], descriptionId, errorId].filter(Boolean).join(' ') ||
    undefined;

  const control = cloneElement(children, {
    id: fieldId,
    required: required || childProps.required || undefined,
    'aria-invalid': error ? true : childProps['aria-invalid'],
    'aria-describedby': describedBy,
  } as FieldAriaProps);

  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={fieldId}>
        {label}
        {required ? (
          <span aria-hidden="true" className="ml-0.5 text-destructive">
            *
          </span>
        ) : null}
      </Label>
      {control}
      {showDescription ? (
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {description}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-destructive-subtle-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
