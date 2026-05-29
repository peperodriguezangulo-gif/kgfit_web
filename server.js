require('dotenv').config();
const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ── MIDDLEWARE ──
app.use(cors({ origin: process.env.DOMAIN || 'http://localhost:3000' }));
app.use(express.json());

// Sirve los archivos estáticos del frontend (index.html, etc.)
app.use(express.static(path.join(__dirname, '..')));

// ── PRODUCTOS STRIPE (tarifas KG Fit) ──
// Estos IDs los obtienes desde tu dashboard de Stripe
// Por ahora usamos precios dinámicos (price_data)
const TARIFAS = {
  'anual': {
    nombre: 'Tarifa Anual — Piscina + Gimnasio',
    descripcion: 'Primer mes: 9,95€. Desde el 2º mes: 29,95€/mes. Permanencia 12 meses. Incluye piscina, spa y todas las clases.',
    precio_centimos: 995, // 9,95€ en céntimos (primer mes)
    modo: 'payment', // pago único del primer mes
    matricula: 2500, // 25€ matrícula
  },
  'semestral': {
    nombre: 'Tarifa Semestral — Piscina + Gimnasio',
    descripcion: 'Primer mes: 9,95€. Desde el 2º mes: 34,95€/mes. Permanencia 6 meses. Incluye piscina, spa y todas las clases.',
    precio_centimos: 995,
    modo: 'payment',
    matricula: 2500,
  },
  'familiar': {
    nombre: 'Tarifa Familiar — Piscina + Gimnasio',
    descripcion: 'Padres + 2 hijos hasta 14 años. 59,95€/mes. Permanencia 12 meses. Incluye piscina, spa y todas las clases.',
    precio_centimos: 5995,
    modo: 'payment',
    matricula: 2500,
  },
  'trimestral': {
    nombre: 'Tarifa Trimestral — Piscina + Gimnasio',
    descripcion: '39,95€/mes. Permanencia 3 meses. Incluye piscina, spa y todas las clases.',
    precio_centimos: 3995,
    modo: 'payment',
    matricula: 2500,
  },
  'mensual-gym': {
    nombre: 'Tarifa Mensual — Solo Gimnasio',
    descripcion: 'Primer mes: 39,50€. Desde el 2º mes: 36,50€/mes. Sin permanencia. Matrícula gratis. No incluye piscina.',
    precio_centimos: 3950,
    modo: 'payment',
    matricula: 0,
  },
  'mensual-completo': {
    nombre: 'Tarifa Mensual Completo — Piscina + Gimnasio',
    descripcion: '47,50€/mes. Sin permanencia. Matrícula gratis. Incluye piscina, spa y todas las clases.',
    precio_centimos: 4750,
    modo: 'payment',
    matricula: 0,
  },
};

// ── ENDPOINT: Crear sesión de pago Stripe ──
app.post('/api/crear-sesion', async (req, res) => {
  const { tarifa_id, nombre, email, telefono, dni } = req.body;

  if (!tarifa_id || !email || !nombre) {
    return res.status(400).json({ error: 'Faltan datos obligatorios.' });
  }

  const tarifa = TARIFAS[tarifa_id];
  if (!tarifa) {
    return res.status(400).json({ error: 'Tarifa no válida.' });
  }

  try {
    // Construir líneas del pedido
    const line_items = [
      {
        price_data: {
          currency: 'eur',
          product_data: {
            name: tarifa.nombre,
            description: tarifa.descripcion,
            images: ['https://peperodriguezangulo-gif.github.io/kgfit-privacy/logo-og.png'],
          },
          unit_amount: tarifa.precio_centimos,
        },
        quantity: 1,
      },
    ];

    // Añadir matrícula si aplica
    if (tarifa.matricula > 0) {
      line_items.push({
        price_data: {
          currency: 'eur',
          product_data: {
            name: 'Matrícula KG Fit',
            description: 'Pago único de alta como socio. Incluye tarjeta de acceso (6€).',
          },
          unit_amount: tarifa.matricula + 600, // matrícula + tarjeta acceso
        },
        quantity: 1,
      });
    }

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items,
      mode: 'payment',
      customer_email: email,
      metadata: {
        nombre,
        telefono: telefono || '',
        dni: dni || '',
        tarifa_id,
      },
      locale: 'es',
      success_url: `${process.env.DOMAIN}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.DOMAIN}/#tarifas`,
      payment_intent_data: {
        description: `KG Fit Osuna — ${tarifa.nombre}`,
        metadata: { nombre, telefono: telefono || '', dni: dni || '' },
      },
    });

    res.json({ url: session.url });

  } catch (err) {
    console.error('Error Stripe:', err.message);
    res.status(500).json({ error: 'Error al crear la sesión de pago.' });
  }
});

// ── ENDPOINT: Webhook Stripe (confirmar pagos) ──
app.post('/api/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Procesar eventos
  switch (event.type) {
    case 'checkout.session.completed':
      const session = event.data.object;
      console.log(`✅ Pago completado:`, {
        email: session.customer_email,
        nombre: session.metadata.nombre,
        tarifa: session.metadata.tarifa_id,
        importe: `${(session.amount_total / 100).toFixed(2)}€`,
      });
      // Aquí puedes: enviar email de bienvenida, crear socio en tu sistema, etc.
      break;

    case 'payment_intent.payment_failed':
      console.log('❌ Pago fallido:', event.data.object.id);
      break;
  }

  res.json({ received: true });
});

// ── ENDPOINT: Verificar sesión completada ──
app.get('/api/sesion/:id', async (req, res) => {
  try {
    const session = await stripe.checkout.sessions.retrieve(req.params.id);
    res.json({
      status: session.payment_status,
      nombre: session.metadata.nombre,
      email: session.customer_email,
      tarifa: session.metadata.tarifa_id,
      importe: `${(session.amount_total / 100).toFixed(2)}€`,
    });
  } catch (err) {
    res.status(404).json({ error: 'Sesión no encontrada.' });
  }
});

// ── START ──
app.listen(PORT, () => {
  console.log(`🏋️  KG Fit Server corriendo en http://localhost:${PORT}`);
  console.log(`   Stripe: ${process.env.STRIPE_SECRET_KEY ? '✅ Configurado' : '⚠️  Falta STRIPE_SECRET_KEY'}`);
});
