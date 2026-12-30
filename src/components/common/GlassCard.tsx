import React from 'react';

interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
  hoverable?: boolean;
  glow?: boolean;
}

export const GlassCard: React.FC<GlassCardProps> = ({
  children,
  className = '',
  hoverable = false,
  glow = false,
  ...props
}) => {
  return (
    <div
      className={`glass-panel rounded-3xl p-6 relative overflow-hidden transition-all duration-300 ${
        hoverable ? 'glass-card-hover cursor-pointer' : ''
      } ${glow ? 'border-glow-flash border-[#FF7A00]/40' : ''} ${className}`}
      {...props}
    >
      {glow && (
        <div className="absolute -top-24 -right-24 w-48 h-48 bg-[#FF7A00]/15 rounded-full blur-3xl pointer-events-none" />
      )}
      {children}
    </div>
  );
};
