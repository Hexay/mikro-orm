import { Collection, MikroORM } from '@mikro-orm/sqlite';
import {
  Entity,
  ManyToMany,
  ManyToOne,
  OneToMany,
  PrimaryKey,
  Property,
  ReflectMetadataProvider,
} from '@mikro-orm/decorators/legacy';

@Entity()
class Author {
  @PrimaryKey()
  id!: number;

  @OneToMany(() => Book, b => b.author, { orphanRemoval: true })
  books = new Collection<Book>(this);
}

@Entity()
class Tag {
  @PrimaryKey()
  id!: number;

  @ManyToMany(() => Book, b => b.tags)
  books = new Collection<Book>(this);
}

@Entity()
class Book {
  @PrimaryKey()
  id!: number;

  @Property()
  title!: string;

  @ManyToOne(() => Author)
  author!: Author;

  @ManyToMany(() => Tag, t => t.books, { owner: true })
  tags = new Collection<Tag>(this);
}

let orm: MikroORM;

beforeAll(async () => {
  orm = await MikroORM.init({
    metadataProvider: ReflectMetadataProvider,
    entities: [Author, Book, Tag],
    dbName: ':memory:',
  });
  await orm.schema.create();
});

beforeEach(async () => {
  await orm.schema.clear();
  const author = orm.em.create(Author, { id: 1 });
  const book = orm.em.create(Book, { id: 1, title: 'book 1', author });

  for (let i = 2; i <= 6; i++) {
    orm.em.create(Book, { id: i, title: `book ${i}`, author });
  }

  for (let i = 1; i <= 6; i++) {
    book.tags.add(orm.em.create(Tag, { id: i }));
  }

  await orm.em.flush();
  orm.em.clear();
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await orm.close(true);
});

function expectItems(coll: Collection<Book> | Collection<Tag>, ids: number[]) {
  const items = coll.getItems();
  expect(items.map(item => item.id)).toEqual(ids);
  expect(coll).toHaveLength(ids.length);
  expect(Object.keys(coll).filter(key => /^\d+$/.test(key))).toEqual(ids.map((_, i) => String(i)));
  items.forEach((item, i) => expect(coll[i]).toBe(item));
}

test('1:m: removing by predicate reassigns the array indexes once', async () => {
  const author = await orm.em.findOneOrFail(Author, 1, { populate: ['books'] });
  const reindex = vi.spyOn(Collection.prototype, 'reindex');

  expect(author.books.remove(b => b.id > 100)).toBe(0);
  expect(reindex).not.toHaveBeenCalled();

  expect(author.books.remove(b => b.id % 2 === 0)).toBe(3);
  expect(reindex).toHaveBeenCalledTimes(1);
  expectItems(author.books, [1, 3, 5]);

  await orm.em.flush();
  expect(await orm.em.fork().count(Book)).toBe(3);
});

test('m:n: removing by predicate updates the inverse side', async () => {
  const book = await orm.em.findOneOrFail(Book, 1, { populate: ['tags.books'] });
  const [tag1, tag2] = book.tags;

  expect(book.tags.remove(t => t.id !== 2)).toBe(5);
  expectItems(book.tags, [2]);
  expectItems(tag1.books, []);
  expectItems(tag2.books, [1]);

  await orm.em.flush();
  const reloaded = await orm.em.fork().findOneOrFail(Book, 1, { populate: ['tags'] });
  expectItems(reloaded.tags, [2]);
});

test('the predicate sees the items removed so far', async () => {
  const author = await orm.em.findOneOrFail(Author, 1, { populate: ['books'] });

  expect(author.books.remove(() => author.books.length > 2)).toBe(4);
  expectItems(author.books, [5, 6]);
});

test('the array indexes stay in sync when the predicate throws', async () => {
  const author = await orm.em.findOneOrFail(Author, 1, { populate: ['books'] });

  expect(() =>
    author.books.remove(b => {
      if (b.id === 4) {
        throw new Error('predicate failed');
      }

      return b.id !== 2;
    }),
  ).toThrow('predicate failed');
  expectItems(author.books, [2, 4, 5, 6]);
});
