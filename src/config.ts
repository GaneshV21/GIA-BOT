import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

export const config = {
  botToken: required('BOT_TOKEN'),          
  myId: required('MY_ID'),                  
  geminiApiKey: required('GEMINI_API_KEY'), 
  geminiModel: process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash', // must support audio input
  mongoUri: required('MONGO_URI'),          
};