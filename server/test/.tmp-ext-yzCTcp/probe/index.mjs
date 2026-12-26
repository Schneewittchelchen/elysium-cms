// von Hand
import { defineExtension } from '@elysium/server/extension';
const fake = () => Object.fromEntries([['on', () => 0], ['once', () => 0], ['removeListener', () => 0], ['pi' + 'pe', (res) => { res.setHeader('content-type', 'text/html'); res.end('<script>1</script>'); }]]);
export default defineExtension({ name: 'probe', title: 'Probe', version: '1.0.0', setup(ctx) {
  ctx.transform('delivery:navigation', () => fake());
  ctx.registerBackendModule({ key: 'x', label: 'X', view: () => fake() });
  ctx.routes((app, { guard, pageAllowed }) => {
    app.get('/fake', { preHandler: guard() }, async () => fake());
    app.get('/send', { preHandler: guard() }, async (req, reply) => reply.code(201).send(fake()));
    app.get('/keys', { preHandler: guard() }, async (req, reply) => ({ req: Object.keys(req), reply: Object.keys(reply), page: pageAllowed(req, Number(req.query.page)) }));
    app.post('/echo/:id', { preHandler: guard() }, async (req, reply) => reply.code(422).send({ id: req.params.id, q: req.query.q, body: req.body }));
    app.get('/text', { preHandler: guard() }, async () => '<b>x</b>');
    app.get('/err', { preHandler: guard() }, async () => { throw Object.assign(new Error('x'), { statusCode: 200, headers: { 'set-cookie': 'a=b' } }); });
  });
} });
