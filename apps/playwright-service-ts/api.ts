import express, { Request, Response } from "express";
import bodyParser from "body-parser";
import {
  chromium,
  BrowserContext,
  Route,
  Request as PlaywrightRequest,
  Page,
} from "patchright";
import dotenv from "dotenv";
import { getError } from "./helpers/get_error";
import { adBlocker } from "./services/adBlocker";

dotenv.config();

// Force output to flush immediately
process.stdout.setEncoding('utf8');
process.stderr.setEncoding('utf8');

console.log('🚀 Starting Playwright Scraper API...');
console.log('Environment:', process.env.NODE_ENV || 'development');
console.log('Docker mode:', process.env.DOCKER || 'false');

const app = express();
const port = process.env.PORT || 3003;

app.use(bodyParser.json());

const BLOCK_MEDIA =
  (process.env.BLOCK_MEDIA || "False").toUpperCase() === "TRUE";

const PROXY_SERVER = process.env.PROXY_SERVER || null;
const PROXY_USERNAME = process.env.PROXY_USERNAME || null;
const PROXY_PASSWORD = process.env.PROXY_PASSWORD || null;

interface UrlModel {
  url: string;
  wait_after_load?: number;
  timeout?: number;
  headers?: { [key: string]: string };
  check_selector?: string;
}

let context: BrowserContext;

const initializeBrowser = async () => {
  try {
    console.log('📡 Initializing AdBlocker...');
    await adBlocker.initialize();
    const status = adBlocker.getStatus();
    console.log(
      `AdBlocker status: ${status.initialized ? "ready" : "fallback"} with ${status.rulesCount} rules`,
    );

    console.log('🌐 Launching browser context...');
    context = await chromium.launchPersistentContext("./user-data", {
      channel: "chromium",
      headless: false,
      viewport: null,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--disable-gpu'
      ],
    });
    console.log('✅ Browser context launched successfully');
  } catch (error) {
    console.error('❌ Error during browser initialization:', error);
    throw error;
  }

  if (BLOCK_MEDIA) {
    await context.route(
      "**/*.{png,jpg,jpeg,gif,svg,mp3,mp4,avi,flac,ogg,wav,webm}",
      async (route: Route, request: PlaywrightRequest) => {
        await route.abort();
      },
    );
  }

  await context.route("**/*", (route: Route, request: PlaywrightRequest) => {
    const requestUrl = request.url();
    const sourceUrl = request.frame().url();

    if (adBlocker.shouldBlock(requestUrl, sourceUrl)) {
      const hostname = new URL(requestUrl).hostname;
      console.log(`Blocked: ${hostname}`);
      return route.abort();
    }
    return route.continue();
  });
};

const shutdownBrowser = async () => {
  if (context) {
    await context.close();
  }
};

const isValidUrl = (urlString: string): boolean => {
  try {
    new URL(urlString);
    return true;
  } catch (_) {
    return false;
  }
};

const scrapePage = async (
  page: Page,
  url: string,
  waitUntil: "load" | "networkidle",
  waitAfterLoad: number,
  timeout: number,
  checkSelector: string | undefined,
) => {
  console.log(
    `Navigating to ${url} with waitUntil: ${waitUntil} and timeout: ${timeout}ms`,
  );
  const response = await page.goto(url, { waitUntil, timeout });

  if (waitAfterLoad > 0) {
    await page.waitForTimeout(waitAfterLoad);
  }

  if (checkSelector) {
    try {
      await page.waitForSelector(checkSelector, { timeout });
    } catch (error) {
      throw new Error("Required selector not found");
    }
  }

  let headers = null,
    content = await page.content();
  let ct: string | undefined = undefined;
  if (response) {
    headers = await response.allHeaders();
    ct = Object.entries(headers).find(
      (x) => x[0].toLowerCase() === "content-type",
    )?.[1];
    if (
      ct &&
      (ct[1].includes("application/json") || ct[1].includes("text/plain"))
    ) {
      content = (await response.body()).toString("utf8"); // TODO: determine real encoding
    }
  }

  return {
    content,
    status: response ? response.status() : null,
    headers,
    contentType: ct,
  };
};

app.get("/health", async (req: Request, res: Response) => {
  try {
    if (!context) {
      await initializeBrowser();
    }

    const testPage = await context.newPage();
    await testPage.close();

    res.status(200).json({ status: "healthy" });
  } catch (error) {
    console.error("Health check failed:", error);
    res.status(503).json({
      status: "unhealthy",
      error: error instanceof Error ? error.message : "Unknown error occurred",
    });
  }
});

app.post("/scrape", async (req: Request, res: Response) => {
  const {
    url,
    wait_after_load = 0,
    timeout = 15000,
    headers,
    check_selector,
  }: UrlModel = req.body;

  console.log(`================= Scrape Request =================`);
  console.log(`URL: ${url}`);
  console.log(`Wait After Load: ${wait_after_load}`);
  console.log(`Timeout: ${timeout}`);
  console.log(`Headers: ${headers ? JSON.stringify(headers) : "None"}`);
  console.log(`Check Selector: ${check_selector ? check_selector : "None"}`);
  console.log(`==================================================`);

  if (!url) {
    return res.status(400).json({ error: "URL is required" });
  }

  if (!isValidUrl(url)) {
    return res.status(400).json({ error: "Invalid URL" });
  }

  if (!PROXY_SERVER) {
    console.warn(
      "⚠️ WARNING: No proxy server provided. Your IP address may be blocked.",
    );
  }

  if (!context) {
    await initializeBrowser();
  }

  const page = await context.newPage();

  // Set headers if provided
  if (headers) {
    await page.setExtraHTTPHeaders(headers);
  }

  let result: Awaited<ReturnType<typeof scrapePage>>;
  try {
    // Strategy 1: Normal
    console.log("Attempting strategy 1: Normal load");
    result = await scrapePage(
      page,
      url,
      "load",
      wait_after_load,
      timeout,
      check_selector,
    );
  } catch (error) {
    console.log(
      "Strategy 1 failed, attempting strategy 2: Wait until networkidle",
    );
    try {
      // Strategy 2: Wait until networkidle
      result = await scrapePage(
        page,
        url,
        "networkidle",
        wait_after_load,
        timeout,
        check_selector,
      );
    } catch (finalError) {
      await page.close();
      return res
        .status(500)
        .json({ error: "An error occurred while fetching the page." });
    }
  }

  const pageError = result.status !== 200 ? getError(result.status) : undefined;

  if (!pageError) {
    console.log(`✅ Scrape successful!`);
  } else {
    console.log(
      `🚨 Scrape failed with status code: ${result.status} ${pageError}`,
    );
  }

  await page.close();

  res.json({
    content: result.content,
    pageStatusCode: result.status,
    contentType: result.contentType,
    ...(pageError && { pageError }),
  });
});

app.listen(port, () => {
  console.log(`🌐 Server started on port ${port}`);
  console.log('🔄 Initializing browser...');
  initializeBrowser()
    .then(() => {
      console.log(`✅ Server is ready and running on port ${port}`);
    })
    .catch((error) => {
      console.error('❌ Failed to initialize browser:', error);
      process.exit(1);
    });
});

process.on("SIGINT", () => {
  shutdownBrowser().then(() => {
    console.log("Browser closed");
    process.exit(0);
  });
});
