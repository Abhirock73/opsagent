// In-memory stand-in for the few Mongoose operations the app uses, so tests run
// without a database server. It is NOT MongoDB: run with MONGODB_URI set to test
// against a real one.
import mongoose from 'mongoose';
import * as models from '../src/models.js';

const { BSON } = mongoose.mongo;
const clone = (o) => BSON.deserialize(BSON.serialize(o));
let clock = 0;
const now = () => new Date((clock = Math.max(Date.now(), clock + 1)));

export function useMemoryDb() {
  for (const Model of Object.values(models).filter((m) => m?.prototype instanceof mongoose.Model)) {
    const rows = new Map();
    const matches = (row, filter = {}) => Object.entries(filter).every(([k, v]) => String(row[k]) === String(v));
    const hydrate = (row) => Model.hydrate(clone(row));
    const select = (filter) => [...rows.values()].filter((r) => matches(r, filter));

    const query = (filter, one) => {
      let sort;
      let max;
      let lean = false;
      const q = {
        sort: (s) => ((sort = Object.entries(s)[0]), q),
        limit: (n) => ((max = n), q),
        lean: () => ((lean = true), q),
        then(resolve, reject) {
          let out = select(filter);
          if (sort) out.sort((a, b) => (a[sort[0]] > b[sort[0]] ? 1 : a[sort[0]] < b[sort[0]] ? -1 : 0) * sort[1]);
          if (max) out = out.slice(0, max);
          out = out.map((r) => (lean ? clone(r) : hydrate(r)));
          return Promise.resolve(one ? out[0] ?? null : out).then(resolve, reject);
        },
      };
      return q;
    };

    Model.find = (filter) => query(filter, false);
    Model.findOne = (filter) => query(filter, true);
    Model.findById = (id) => query({ _id: id }, true);
    Model.create = async (data) => {
      if (Array.isArray(data)) return Promise.all(data.map((d) => Model.create(d)));
      const doc = new Model(data);
      await doc.validate();
      const stamp = now();
      rows.set(doc.id, clone({ ...doc.toObject(), createdAt: stamp, updatedAt: stamp }));
      return hydrate(rows.get(doc.id));
    };
    Model.prototype.save = async function save() {
      rows.set(this.id, clone({ ...this.toObject(), updatedAt: now() }));
      return this;
    };
    Model.updateOne = async (filter, patch) => {
      const row = select(filter)[0];
      if (row) Object.assign(row, patch);
    };
    Model.deleteMany = async (filter) => {
      for (const r of select(filter)) rows.delete(String(r._id));
    };
  }
}
