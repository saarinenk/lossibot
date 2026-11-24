import { Telegraf } from "telegraf";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { botCommands } from "./botCommands";

const getToken = async () => {
  // For local development, use a test token
  if (process.env.STAGE === "local") {
    return "test_token";
  }
  
  const ssm = new SSMClient({});
  const result = await ssm.send(
    new GetParameterCommand({
      Name: "/lossibot/prod/token",
      WithDecryption: true,
    })
  );
  
  return result?.Parameter?.Value ?? "";
};

export const webhook = async (event: any) => {
  const tokenValue = await getToken();
  const bot = new Telegraf(tokenValue, {
    telegram: { webhookReply: true },
  });

  botCommands(bot);

  const response = {
    statusCode: 200,
    headers: {
      "Access-Control-Allow-Origin": "*",
    },
    body: "",
  };

  if (!event.body) {
    return response;
  }

  try {
    const update = JSON.parse(event.body);
    await bot.handleUpdate(update);
  } catch (error) {
    console.log("error:", error);
  }

  return response;
};

export const setWebhook = async (event: any) => {
  const tokenValue = await getToken();
  const bot = new Telegraf(tokenValue, {
    telegram: { webhookReply: true },
  });

  const response = {
    statusCode: 404,
    headers: {
      "Access-Control-Allow-Origin": "*",
    },
    body: "",
  };

  try {
    let url = `https://${event.headers.Host}/${event.requestContext.stage}/webhook`;
    await bot.telegram.setWebhook(url);
    response.statusCode = 200;
  } catch (error) {
    console.log("error:", error);
  }

  return response;
};
