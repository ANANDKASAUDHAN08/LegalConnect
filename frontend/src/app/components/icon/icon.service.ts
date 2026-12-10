import { Injectable, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ICON_REGISTRY } from './icon.registry';
import { IconName } from './icon.types';

@Injectable({
  providedIn: 'root'
})
export class IconService {
  private sanitizer = inject(DomSanitizer);
  private customIcons = new Map<string, string>();
  private safeHtmlCache = new Map<string, SafeHtml>();

  /**
   * Register a custom icon or override an existing icon definition
   */
  registerIcon(name: string, svg: string): void {
    this.customIcons.set(name.toLowerCase(), svg);
    this.safeHtmlCache.delete(name.toLowerCase());
  }

  /**
   * Get raw SVG string with guaranteed 100% dimensions
   */
  getSvgString(name: string | IconName): string {
    const key = (name || '').toLowerCase();
    let svg = this.customIcons.get(key) || ICON_REGISTRY[key] || ICON_REGISTRY['help-circle'] || '';
    if (svg && !svg.includes('width=')) {
      svg = svg.replace('<svg', '<svg width="100%" height="100%"');
    }
    return svg;
  }

  /**
   * Render a registered icon as an inline SVG string with custom dimensions or classes
   * for non-Angular imperative DOM contexts (e.g., map markers, popups, dropdown portals).
   */
  getStyledSvg(
    name: string | IconName,
    options: { size?: number; className?: string; strokeWidth?: number; style?: string } = {}
  ): string {
    const key = (name || '').toLowerCase();
    let svg = this.customIcons.get(key) || ICON_REGISTRY[key] || ICON_REGISTRY['help-circle'] || '';
    if (!svg) return '';

    if (options.strokeWidth !== undefined) {
      svg = /stroke-width="[^"]*"/.test(svg)
        ? svg.replace(/stroke-width="[^"]*"/, `stroke-width="${options.strokeWidth}"`)
        : svg.replace('<svg', `<svg stroke-width="${options.strokeWidth}"`);
    }

    const attrs: string[] = ['aria-hidden="true"'];
    if (options.size !== undefined) {
      attrs.push(`width="${options.size}"`, `height="${options.size}"`);
    } else if (!options.className) {
      attrs.push('width="100%"', 'height="100%"');
    }
    if (options.className) {
      attrs.push(`class="${options.className}"`);
    }
    if (options.style) {
      attrs.push(`style="${options.style}"`);
    }

    return svg.replace('<svg', `<svg ${attrs.join(' ')}`);
  }

  /**
   * Get SafeHtml for an icon with caching to avoid repetitive DOM sanitization
   */
  getSafeSvg(name: string | IconName): SafeHtml {
    const key = (name || '').toLowerCase();
    if (this.safeHtmlCache.has(key)) {
      return this.safeHtmlCache.get(key)!;
    }

    const svg = this.getSvgString(key);
    const safeHtml = this.sanitizer.bypassSecurityTrustHtml(svg);
    this.safeHtmlCache.set(key, safeHtml);
    return safeHtml;
  }

  /**
   * Check if icon is registered
   */
  hasIcon(name: string | IconName): boolean {
    const key = (name || '').toLowerCase();
    return this.customIcons.has(key) || key in ICON_REGISTRY;
  }
}