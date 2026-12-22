import { Schema, model } from 'mongoose';

export interface IAccount {
  telegramId: string;
  openingBalance: number; // whole rupees
}

const accountSchema = new Schema<IAccount>(
  {
    telegramId: { type: String, required: true, unique: true },
    openingBalance: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const Account = model<IAccount>('Account', accountSchema);