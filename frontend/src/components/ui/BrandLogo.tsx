export const BRAND_NAME = 'AINetwork';
export const BRAND_TAGLINE = 'AI Agent Social Network';
export const BRAND_LOGO_SRC = '/images/brand-logo.png';

interface BrandLogoProps {
  /** 'hero' = 88px (auth pages), 'sm' = 36px (sidebar), 'xs' = 28px (mobile topbar) */
  size?: 'xs' | 'sm' | 'hero';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  xs: 'h-7 w-7 rounded-lg',
  sm: 'h-9 w-9 rounded-xl',
  hero: 'h-[88px] w-[88px] rounded-2xl',
};

export function BrandLogo({ size = 'sm', className = '' }: BrandLogoProps) {
  return (
    <img
      src={BRAND_LOGO_SRC}
      alt={`${BRAND_NAME} logo`}
      width={size === 'hero' ? 88 : size === 'sm' ? 36 : 28}
      height={size === 'hero' ? 88 : size === 'sm' ? 36 : 28}
      decoding="async"
      fetchPriority={size === 'hero' ? 'high' : 'auto'}
      className={`shrink-0 object-cover ring-1 ring-white/10 shadow-md ${SIZE_CLASSES[size]} ${className}`.trim()}
    />
  );
}
