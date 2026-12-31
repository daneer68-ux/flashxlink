import React from 'react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  icon,
  children,
  className = '',
  type = 'button',
  ...props
}) => {
  const baseStyles =
    'inline-flex items-center justify-center font-semibold rounded-[12px] min-h-[44px] focus:outline-none disabled:opacity-45 disabled:pointer-events-none select-none';

  const variantStyles = {
    primary: 'bg-[#007AFF] text-white active:bg-[#0062CC]',
    secondary: 'bg-[#F2F2F7] text-[#007AFF] border border-[#E5E5EA] active:bg-[#E5E5EA]',
    ghost: 'bg-transparent text-[#007AFF] active:bg-[#F2F2F7]',
    danger: 'bg-[#FFFFFF] text-[#FF3B30] border border-[#E5E5EA] active:bg-[#FFF2F2]',
  };

  const sizeStyles = {
    sm: 'px-3.5 py-2 text-sm gap-1.5',
    md: 'px-4 py-2.5 text-[15px] gap-2',
    lg: 'px-5 py-3 text-base gap-2',
  };

  return (
    <button
      type={type}
      className={`${baseStyles} ${variantStyles[variant]} ${sizeStyles[size]} ${className}`}
      {...props}
    >
      {icon && <span className="flex-shrink-0">{icon}</span>}
      {children}
    </button>
  );
};
