import { Schema, model } from 'mongoose';

export type TransactionType = 'expense' | 'income';

export interface ITransaction {
  telegramId: string;
  type: TransactionType;
  amount: number; // whole rupees
  item: string;
  category: string;
  date: Date;
  deleted: boolean;
}

const transactionSchema = new Schema<ITransaction>(
  {
    telegramId: { type: String, required: true, index: true },
    type: { type: String, enum: ['expense', 'income'], required: true },
    amount: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isInteger, message: 'Amount must be whole rupees' },
    },
    item: { type: String, default: 'misc' },
    category: { type: String, default: 'other' },
    date: { type: Date, default: () => new Date() },
    deleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const Transaction = model<ITransaction>('Transaction', transactionSchema);