import { ClipboardCategory, ClipboardItem } from '../types';

export class ClipboardService {
  /**
   * Reads current text content from system clipboard if permissions granted
   */
  public async readSystemClipboard(): Promise<string | null> {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        return await navigator.clipboard.readText();
      }
    } catch (err) {
      console.warn('System clipboard permission denied or unavailable:', err);
    }
    return null;
  }

  /**
   * Copies text to system clipboard with textarea fallback (never rejects unhandled)
   */
  public async copyToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to legacy textarea copy fallback
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  /**
   * Automatically classifies string content into text, url, code, otp, or password
   */
  public classifyContent(text: string): { category: ClipboardCategory } {
    const trimmed = text.trim();

    // Check URL
    if (/^(http|https):\/\/[^ "]+$/.test(trimmed)) {
      return { category: 'url' };
    }

    // Check OTP (6-8 numeric or alphanumeric code)
    if (/^[0-9]{4,8}$/.test(trimmed) || /^[A-Z0-9]{6}$/.test(trimmed)) {
      return { category: 'otp' };
    }

    // Check Code snippet
    if (
      trimmed.includes('function') ||
      trimmed.includes('const ') ||
      trimmed.includes('import ') ||
      trimmed.includes('class ') ||
      trimmed.includes('</') ||
      trimmed.includes('=>')
    ) {
      return { category: 'code' };
    }

    // Check Password like string
    if (trimmed.length > 8 && /[A-Z]/.test(trimmed) && /[0-9]/.test(trimmed) && /[^A-Za-z0-9]/.test(trimmed)) {
      return { category: 'password' };
    }

    return { category: 'text' };
  }

  /**
   * Creates a formatted ClipboardItem
   */
  public createClipboardItem(userId: string, content: string): ClipboardItem {
    const { category } = this.classifyContent(content);
    return {
      id: 'clip_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
      userId,
      content,
      category,
      createdAt: Date.now(),
    };
  }
}

export const clipboardService = new ClipboardService();
