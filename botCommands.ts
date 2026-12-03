import { Markup, Telegraf } from "telegraf";
import got from "got/dist/source";
import Context from "telegraf/typings/context";
import { Response } from "got";
import { formatInTimeZone } from "date-fns-tz";
import { Update } from "telegraf/typings/core/types/typegram";
import * as cheerio from 'cheerio';

interface FerrySchedule {
  sections: Sections;
}

interface Sections {
  [key: string]: Ferry[];
}

interface Ferry {
  id: number;
  name: string;
  owner: number;
  link: string;
  categories: string[];
  published: number;
  "aikataulu-voimassa-alkaen": Date;
  "aikataulu-voimassa-paattyy": Date;
  lahto: string;
  lahtoajat: string[];
  lisatietoja: string;
  paluu: string;
  paluuajat: string[];
  viikonpaiva: string[];
}

type Location = "Vartsala" | "mainland";

const VARTSALA_PAGE_URL =
  "https://www.finferries.fi/lauttaliikenne/lauttapaikat-ja-aikataulut/vartsala.html";

// Last known timetable URL, used if the lookup below fails.
const FALLBACK_TIMETABLE_URL =
  "https://www.finferries.fi/koodiviidakko/aikataulu/vartsala-1.10.2025-alkaen.html";

// The Vartsala page lists its timetable link(s) in a data attribute, e.g.
// data-timetable-url="https://.../vartsala-1.10.2025-alkaen.html, "
// Some ferries list several (weekday/weekend/holiday), so return all of them.
export const parseTimetableUrls = (pageHtml: string): string[] => {
  const $ = cheerio.load(pageHtml);
  const raw = $("#product__ajax_timetable").attr("data-timetable-url") ?? "";
  return raw
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url.startsWith("https://"));
};

// Vartsala has a single daily timetable, so use the first link.
// An empty list gives undefined, which falls back to FALLBACK_TIMETABLE_URL.
export const pickTimetableUrl = (urls: string[]): string | undefined => urls[0];

const findTimetableUrl = async (): Promise<string> => {
  try {
    const page = await got(VARTSALA_PAGE_URL, { timeout: 5000 });
    return pickTimetableUrl(parseTimetableUrls(page.body)) ?? FALLBACK_TIMETABLE_URL;
  } catch (error) {
    console.log("timetable lookup failed, using fallback:", error);
    return FALLBACK_TIMETABLE_URL;
  }
};

export interface Departure {
  time: string; // "HH:mm"
  onOrder: boolean; // marked "*(T" in the timetable: must be ordered by phone
}

interface Schedule {
  Vartsala: Departure[];
  mainland: Departure[];
}

const ORDER_PHONE = "+358 40 013 8239";
const DEPARTURES_TO_SHOW = 3;

// Timetable list items look like "08:40" or "23:10 *(T" (on-order departure).
export const parseDepartures = (items: string[]): Departure[] =>
  items.flatMap((text) => {
    const match = text.trim().match(/^(\d{2}:\d{2})/);
    return match ? [{ time: match[1], onOrder: /\(T|T\)/.test(text) }] : [];
  });

// The timetable page has two lists: departures from Vartsala first, then from the mainland.
export const getSchedule = async (): Promise<Schedule | null> => {
  try {
    const response = await got(await findTimetableUrl(), { timeout: 5000 });
    const $ = cheerio.load(response.body);
    const items = (list: ReturnType<typeof $>) =>
      list.find("li").map((_, elem) => $(elem).text()).get();

    return {
      Vartsala: parseDepartures(items($("ul").first())),
      mainland: parseDepartures(items($("ul").last())),
    };
  } catch (error) {
    console.log("error:", error);
    return null;
  }
};

// The next departures after `now` ("HH:mm"), continuing into tomorrow's
// timetable after the last departure of the day.
export const nextDepartures = (
  departures: Departure[],
  now: string,
  count = DEPARTURES_TO_SHOW
): Departure[] => {
  const laterToday = departures.filter((d) => d.time > now);
  return [...laterToday, ...departures].slice(0, count);
};

export const formatMessage = (departures: Departure[], location: Location): string => {
  const lines = departures.map(
    (d) => `<b>${d.time}</b>${d.onOrder ? " (on order)" : ""}`
  );
  const orderNote = departures.some((d) => d.onOrder)
    ? `\n\nOn-order departures must be ordered at least 15 minutes in advance: call ${ORDER_PHONE}.`
    : "";
  return `Next departures from ${location}:\n${lines.join("\n")}${orderNote}`;
};

export const getMessage = async (location: Location): Promise<string> => {
  const schedule = await getSchedule();
  const departures = schedule?.[location] ?? [];

  if (!departures.length) {
    return `Sorry, I couldn't fetch the ferry schedule. Please try again later or check the schedule directly at <a href='${VARTSALA_PAGE_URL}'>Finferries website</a>.`;
  }

  const now = formatInTimeZone(new Date(), "Europe/Helsinki", "HH:mm");
  return formatMessage(nextDepartures(departures, now), location);
};

const inlineMessageKeyboard = Markup.inlineKeyboard([
  Markup.button.callback("Vartsala (island)", "Vartsala"),
  Markup.button.callback("Kivimaa (mainland)", "mainland"),
]);

export const botCommands = (bot: Telegraf<Context<Update>>) => {
  bot.start(async (ctx) => {
    ctx.replyWithHTML(
      "Welcome to check the next departure times for Vartsalan lossi in Kustavi, Finland! <b>Send any message to the bot to wake it up.</b>"
    );
    ctx.from?.id &&
      (await ctx.telegram.sendMessage(
        ctx.from.id,
        "Hi there! Where are you?",
        inlineMessageKeyboard
      ));
  });

  bot.help((ctx) =>
    ctx.reply("Send any message to the bot to get the next departures.")
  );

  bot.on("sticker", (ctx) => ctx.reply("⛴ Try sending me a message."));

  bot.on("text", async (ctx) => {
    ctx.from &&
      (await ctx.telegram.sendMessage(
        ctx.from.id,
        "Hi there! Where are you?",
        inlineMessageKeyboard
      ));
  });

  bot.action("Vartsala", async (ctx) =>
    ctx.replyWithHTML(await getMessage("Vartsala"))
  );

  bot.action("mainland", async (ctx) =>
    ctx.replyWithHTML(await getMessage("mainland"))
  );
};
