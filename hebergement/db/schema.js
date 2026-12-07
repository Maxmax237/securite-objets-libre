import {sqliteTable,text,integer,real} from 'drizzle-orm/sqlite-core';
export const credentials=sqliteTable('credentials',{
 id:text().primaryKey(), owner:text().notNull(), tenant:text().notNull(), pub:text().notNull(), counter:integer().notNull()
});
export const challenges=sqliteTable('challenges',{
 id:text().primaryKey(), kind:text().notNull(),tenant:text().notNull(), owner:text().notNull(), challenge:text().notNull(), expires:integer().notNull()
});
export const sessions=sqliteTable('sessions',{
 id:text().primaryKey(), tenant:text().notNull(),owner:text().notNull(),expires:integer().notNull(),guest:integer().notNull()
});
export const items=sqliteTable('items',{
 id:text().primaryKey(),owner:text(),name:text(),kind:text().notNull(),claim:text().unique(),writer:text().unique(),
 fix:text(), measured:real(), lost:integer().default(0).notNull()
});

export const accounts = sqliteTable('accounts', {
 tenant: text().primaryKey(),
 owner: text().notNull().unique()
});

export const passwordProfiles = sqliteTable('password_profiles', {
 tenant: text().primaryKey(), username: text().notNull(), salt: text().notNull(), verifier: text().notNull(),
 attempts: integer().notNull().default(0), window_end: integer().notNull().default(0)
});
export const itemDetails = sqliteTable('item_details', {
 item: text().primaryKey().references(()=>items.id,{onDelete:'cascade'}), platform: text().notNull().default(''), identifiers: text()
});

export const itemAssistance = sqliteTable('item_assistance', {
 item: text().primaryKey().references(()=>items.id,{onDelete:'cascade'}),
 tag_hash: text().unique(), tag_box: text(), report: text(), received: integer(),
 share_hash: text().unique(), share_box: text(), expires: integer()
});
