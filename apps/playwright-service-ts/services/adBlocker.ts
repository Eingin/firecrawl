import {
  Engine,
  RuleStorage,
  BufferRuleList,
  Request,
  RequestType,
  setConfiguration,
} from '@adguard/tsurlfilter';

export class AdBlockerService {
  private engine: Engine | null = null;
  private isInitialized = false;
  private fallbackDomains = [
    "doubleclick.net",
    "adservice.google.com",
    "googlesyndication.com",
    "googletagservices.com",
    "googletagmanager.com",
    "google-analytics.com",
    "adsystem.com",
    "adservice.com",
    "adnxs.com",
    "ads-twitter.com",
    "facebook.net",
    "fbcdn.net",
    "amazon-adsystem.com",
  ];

  async initialize(): Promise<void> {
    try {
      console.log('Initializing AdBlocker service...');
      
      // Set AdGuard configuration
      setConfiguration({
        engine: 'extension',
        version: '1.0.0',
        verbose: false,
      });

      // Fetch the AdGuard filter list
      const filterUrl = 'https://adguardteam.github.io/HostlistsRegistry/assets/filter_1.txt';
      console.log(`Fetching filter list from ${filterUrl}...`);
      
      const response = await fetch(filterUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch filter list: ${response.status}`);
      }
      
      const rawFilterList = await response.text();
      console.log(`Fetched filter list with ${rawFilterList.split('\n').length} lines`);

      // Create rule storage and engine directly with the raw filter list
      const list = new BufferRuleList(0, rawFilterList, false, false);
      const ruleStorage = new RuleStorage([list]);
      
      this.engine = new Engine(ruleStorage);
      this.isInitialized = true;
      
      console.log(`AdBlocker initialized with ${this.engine.getRulesCount()} rules`);
    } catch (error) {
      console.error('Failed to initialize AdBlocker service:', error);
      console.log('Will fall back to basic domain blocking');
      this.isInitialized = false;
    }
  }

  shouldBlock(url: string, sourceUrl?: string): boolean {
    if (!this.isInitialized || !this.engine) {
      // Fallback to original domain-based blocking
      const hostname = new URL(url).hostname;
      return this.fallbackDomains.some((domain) => hostname.includes(domain));
    }

    try {
      // Create a request object for AdGuard matching
      const request = new Request(
        url,
        sourceUrl || '',
        this.getRequestType(url)
      );
      
      // Check if request should be blocked
      const result = this.engine.matchRequest(request);
      const basicResult = result.getBasicResult();
      
      // Block if there's a blocking rule and it's not allowlisted
      return basicResult !== null && !basicResult.isAllowlist();
    } catch (error) {
      console.error('Error checking request with AdGuard engine:', error);
      // Fallback to domain-based blocking on error
      const hostname = new URL(url).hostname;
      return this.fallbackDomains.some((domain) => hostname.includes(domain));
    }
  }

  private getRequestType(url: string): RequestType {
    const urlObj = new URL(url);
    const pathname = urlObj.pathname.toLowerCase();
    
    // Determine request type based on file extension
    if (pathname.match(/\.(js|mjs)$/)) {
      return RequestType.Script;
    } else if (pathname.match(/\.(css)$/)) {
      return RequestType.Stylesheet;
    } else if (pathname.match(/\.(png|jpg|jpeg|gif|svg|webp|ico)$/)) {
      return RequestType.Image;
    } else if (pathname.match(/\.(mp4|webm|mp3|wav|ogg)$/)) {
      return RequestType.Media;
    } else if (pathname.match(/\.(woff|woff2|ttf|eot)$/)) {
      return RequestType.Font;
    } else {
      return RequestType.Other;
    }
  }

  getStatus(): { initialized: boolean; rulesCount: number } {
    return {
      initialized: this.isInitialized,
      rulesCount: this.engine ? this.engine.getRulesCount() : 0,
    };
  }
}

// Export singleton instance
export const adBlocker = new AdBlockerService();