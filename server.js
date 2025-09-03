require('dotenv').config();
const express = require('express');
const { OpenAI } = require('openai');
const http = require('http');
const { Server } = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const session = require('express-session');
const bcrypt = require('bcrypt');
const schedule = require('node-schedule');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const port = 3060;

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

app.use(express.static('public'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(
  session({
    secret: 'wsxdcfvgbhnji,kol;p^poijuhg',
    resave: false,
    saveUninitialized: false,
  })
);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Initialisation de la base de données SQLite
const db = new sqlite3.Database('./users.db', (err) => {
  if (err) console.error('Erreur connexion BDD:', err.message);
  console.log('Connecté à la base de données SQLite.');
});

db.serialize(() => {
  // Table utilisateurs
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL
    )
  `);

  // Table conversations
  db.run(`
    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_number TEXT NOT NULL,
      user_message TEXT NOT NULL,
      reply TEXT NOT NULL,
      timestamp TEXT NOT NULL
    )
  `);

  // Table configuration chatbot
  db.run(`
    CREATE TABLE IF NOT EXISTS chatbot_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      company TEXT,
      description TEXT,
      role TEXT NOT NULL,
      use_emojis INTEGER NOT NULL DEFAULT 0,
      corpus TEXT,
      tone TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    )
  `);

  // Table rendez-vous
  db.run(`
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      appointment_date TEXT NOT NULL,
      appointment_time TEXT NOT NULL,
      from_number TEXT NOT NULL,
      timestamp TEXT NOT NULL
    )
  `);

  // Table automatisations
  db.run(`
    CREATE TABLE IF NOT EXISTS automations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_name TEXT NOT NULL,
      recipients TEXT NOT NULL,
      message TEXT NOT NULL,
      send_date TEXT NOT NULL,
      send_time TEXT NOT NULL,
      recurrence TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    )
  `);

  // Table commandes
  db.run(`
    CREATE TABLE IF NOT EXISTS commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      phone_number TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      products TEXT NOT NULL,
      total_price REAL NOT NULL,
      delivery_date TEXT NOT NULL,
      delivery_time TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'A livrer',
      timestamp TEXT NOT NULL
    )
  `);

  // Table URL de transaction
  db.run(`
    CREATE TABLE IF NOT EXISTS transaction_url (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL DEFAULT 'http://localhost:3060'
    )
  `);

  // Insérer URL par défaut
  db.get('SELECT * FROM transaction_url LIMIT 1', (err, row) => {
    if (err) console.error('Erreur vérification transaction_url:', err.message);
    if (!row) {
      db.run('INSERT INTO transaction_url (url) VALUES (?)', ['http://localhost:3060'], (err) => {
        if (err) console.error('Erreur insertion URL par défaut:', err.message);
        else console.log('URL de transaction par défaut initialisée: http://localhost:3060');
      });
    }
  });
});

// Middleware authentification
const isAuthenticated = (req, res, next) => {
  if (req.session.user) return next();
  res.redirect('/login');
};

// Charger URL de transaction
let transactionUrl = 'http://localhost:3060';
db.get('SELECT url FROM transaction_url LIMIT 1', (err, row) => {
  if (err) console.error('Erreur chargement transaction_url:', err.message);
  if (row) transactionUrl = row.url;
  console.log('URL de transaction chargée:', transactionUrl);
});

// Configuration par défaut du chatbot
let chatbotConfig = {
  name: 'Assistant',
  company: '',
  description: '',
  role: `
    Votre rôle est d’accompagner les utilisateurs et de répondre à leurs questions de manière pertinente et détaillée. Réponds uniquement à leur question. Sois polie et chaleureuse. Dis bonjour juste une fois au premier message. Ne brisez jamais le personnage. Retiens le prénom des utilisateurs dans l’historique. Quand tu te présentes, propose aussi toutes tes missions.
    - Si l’utilisateur veut prendre un rendez-vous, collecte progressivement son nom, prénom, motif de la visite, date et heure souhaitées en posant une question à la fois en fonction de l’historique, puis génère un lien ({TRANSACTION_URL}/appointment) avec ces informations en paramètres GET (ex. ?first_name=Jean&last_name=Dupont&reason=Consultation&date=2025-04-10&time=14:30&from=<numero>).
    
  `,
  use_emojis: false,
  corpus: '',
  tone: 'Ton professionnel',
  is_active: 1,
};

// Charger configuration chatbot depuis BDD
db.get('SELECT * FROM chatbot_config ORDER BY id DESC LIMIT 1', (err, row) => {
  if (err) console.error('Erreur chargement de chatbot_config:', err.message);
  if (row) {
    chatbotConfig = {
      name: row.name,
      company: row.company || '',
      description: row.description || '',
      role: row.role,
      use_emojis: !!row.use_emojis,
      corpus: row.corpus || '',
      tone: row.tone,
      is_active: row.is_active !== undefined ? row.is_active : 1,
    };
  }
  console.log('Configuration du chatbot :', chatbotConfig);
});

// Routes
app.get('/login', (req, res) => {
  res.render('login', { error: null });
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  db.get('SELECT * FROM users WHERE username = ?', [username], (err, row) => {
    if (err) return res.status(500).send('Erreur serveur');
    if (!row) return res.render('login', { error: 'Utilisateur non trouvé' });

    bcrypt.compare(password, row.password, (err, result) => {
      if (err) return res.status(500).send('Erreur serveur');
      if (!result) return res.render('login', { error: 'Mot de passe incorrect' });

      req.session.user = { id: row.id, username: row.username };
      res.redirect('/');
    });
  });
});

app.get('/', isAuthenticated, (req, res) => {
  db.all('SELECT * FROM conversations', (err, rows) => {
    if (err) return res.status(500).send('Erreur serveur');
    const totalMessages = rows.length;
    const activeUsers = new Set(rows.map(conv => conv.from_number)).size;
    res.render('index', {
      currentPage: 'dashboard',
      totalChatbots: 1,
      totalMessages,
      activeUsers,
    });
  });
});

app.get('/chat', isAuthenticated, (req, res) => {
  db.all('SELECT * FROM conversations ORDER BY timestamp ASC', (err, conversationRows) => {
    if (err) return res.status(500).send('Erreur lors de la récupération des conversations.');
    db.all('SELECT DISTINCT from_number FROM conversations', (err, numberRows) => {
      if (err) return res.status(500).send('Erreur lors de la récupération des numéros.');
      const fromNumbers = numberRows.map(row => row.from_number);
      res.render('chat', {
        conversations: conversationRows.map(row => ({
          from: row.from_number,
          userMessage: row.user_message,
          reply: row.reply,
          timestamp: row.timestamp,
        })),
        fromNumbers,
        message: 'Votre chatbot est prêt',
        currentPage: 'chat',
      });
    });
  });
});

app.get('/configure', isAuthenticated, (req, res) => {
  const displayConfig = { ...chatbotConfig, role: chatbotConfig.role.replace(/{TRANSACTION_URL}/g, transactionUrl) };
  console.log('URL de transaction affichée dans /configure:', transactionUrl);
  res.render('configure', {
    config: displayConfig,
    transactionUrl,
    currentPage: 'configure',
  });
});

app.post('/configure', isAuthenticated, (req, res) => {
  const { name, company, description, role, use_emojis, corpus, tone, is_active } = req.body;
  chatbotConfig = {
    name: name || 'Assistant',
    company: company || '',
    description: description || '',
    role: role || `
      Votre rôle est d’accompagner les utilisateurs et de répondre à leurs questions de manière pertinente et détaillée. Réponds uniquement à leur question. Sois polie et chaleureuse. Dis bonjour juste une fois au premier message. Ne brisez jamais le personnage. Retiens le prénom des utilisateurs dans l’historique. Quand tu te présentes, propose aussi toutes tes missions.
      - Si l’utilisateur veut prendre un rendez-vous, collecte progressivement son nom, prénom, motif de la visite, date et heure souhaitées en posant une question à la fois en fonction de l’historique, puis génère un lien ({TRANSACTION_URL}/appointment) avec ces informations en paramètres GET (ex. ?first_name=Jean&last_name=Dupont&reason=Consultation&date=2025-04-10&time=14:30&from=<numero>).
      
    `,
    use_emojis: use_emojis === 'on',
    corpus: corpus || '',
    tone: tone || 'Ton professionnel',
    is_active: is_active === 'on' ? 1 : 0,
  };

  db.run(
    'INSERT INTO chatbot_config (name, company, description, role, use_emojis, corpus, tone, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      chatbotConfig.name,
      chatbotConfig.company,
      chatbotConfig.description,
      chatbotConfig.role,
      chatbotConfig.use_emojis ? 1 : 0,
      chatbotConfig.corpus,
      chatbotConfig.tone,
      chatbotConfig.is_active,
    ],
    (err) => {
      if (err) console.error('Erreur sauvegarde config:', err.message);

      if (!chatbotConfig.is_active) {
        Object.keys(schedule.scheduledJobs).forEach(jobId => {
          schedule.scheduledJobs[jobId].cancel();
          console.log(`Tâche ${jobId} annulée car chatbot en pause.`);
        });
      } else {
        db.all("SELECT * FROM automations WHERE status = 'pending'", (err, rows) => {
          if (err) console.error('Erreur chargement automations:', err.message);
          rows.forEach(row => scheduleAutomation(row));
        });
      }

      res.redirect('/chat');
    }
  );
});

// Route pour gérer l'URL de transaction
app.get('/transaction-url', isAuthenticated, (req, res) => {
  db.get('SELECT url FROM transaction_url LIMIT 1', (err, row) => {
    if (err) return res.status(500).send('Erreur lors de la récupération de l’URL.');
    res.render('transaction-url', {
      url: row ? row.url : 'http://localhost:3060',
      currentPage: 'transaction-url',
    });
  });
});

app.post('/transaction-url', isAuthenticated, (req, res) => {
  const { url } = req.body;
  const urlPattern = /^https?:\/\/[^\s/$.?#].[^\s]*$/;
  if (!url || !urlPattern.test(url)) {
    return res.status(400).send('L’URL est requise et doit être valide (ex. http://localhost:3060 ou https://mon-domaine.com).');
  }

  db.run('DELETE FROM transaction_url', (err) => {
    if (err) return res.status(500).send('Erreur lors de la mise à jour de l’URL.');
    db.run('INSERT INTO transaction_url (url) VALUES (?)', [url], (err) => {
      if (err) return res.status(500).send('Erreur lors de la mise à jour de l’URL.');
      transactionUrl = url;
      console.log('URL de transaction mise à jour:', transactionUrl);
      res.redirect('/transaction-url');
    });
  });
});

app.get('/appointment', (req, res) => {
  let { first_name, last_name, reason, date, time, from } = req.query;

  if (!first_name || !reason || !date || !time || !from) {
    return res.status(400).send('Informations manquantes pour le rendez-vous.');
  }

  last_name = last_name || '';

  const timestamp = new Date().toLocaleString();
  db.run(
    'INSERT INTO appointments (first_name, last_name, reason, appointment_date, appointment_time, from_number, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [first_name, last_name, reason, date, time, from, timestamp],
    function (err) {
      if (err) {
        console.error('Erreur enregistrement RDV:', err.message);
        return res.status(500).send('Erreur lors de l’enregistrement du rendez-vous.');
      }

      const appointmentDateTime = new Date(`${date}T${time}:00`);
      const reminder12hBefore = new Date(appointmentDateTime - 12 * 60 * 60 * 1000);
      const reminder1hBefore = new Date(appointmentDateTime - 1 * 60 * 60 * 1000);

      const formatDate = (d) => d.toISOString().split('T')[0];
      const formatTime = (d) => `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;

      const message12h = `Bonjour ${first_name} ${last_name},  
J’espère que vous allez bien ! 😊 Je vous écris pour vous rappeler notre rendez-vous prévu pour **"${reason}"**, à **${time}**, dans 12 heures.  
N’hésitez pas à me faire savoir si vous avez besoin de plus d’informations ou si un ajustement est nécessaire. Au plaisir d’échanger avec vous !  
À très bientôt !`;

      const message1h = `Bonjour ${first_name} ${last_name},  
J’espère que vous allez bien ! 😊 Je vous écris pour vous rappeler que notre rendez-vous pour **"${reason}"** commence dans *1 heure*, à **${time}**.  
N’hésitez pas à me faire savoir si vous avez besoin de plus d’informations. Au plaisir d’échanger avec vous !  
À très bientôt !`;

      db.run(
        'INSERT INTO automations (campaign_name, recipients, message, send_date, send_time, recurrence, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [
          `Rappel 12h - RDV ${first_name} ${last_name}`,
          from,
          message12h,
          formatDate(reminder12hBefore),
          formatTime(reminder12hBefore),
          'none',
          'pending',
          timestamp,
        ],
        function (err) {
          if (err) console.error('Erreur création automatisation 12h:', err.message);
          else {
            const automation12h = {
              id: this.lastID,
              campaign_name: `Rappel 12h - RDV ${first_name} ${last_name}`,
              recipients: from,
              message: message12h,
              send_date: formatDate(reminder12hBefore),
              send_time: formatTime(reminder12hBefore),
              recurrence: 'none',
              status: 'pending',
            };
            scheduleAutomation(automation12h);
          }
        }
      );

      db.run(
        'INSERT INTO automations (campaign_name, recipients, message, send_date, send_time, recurrence, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [
          `Rappel 1h - RDV ${first_name} ${last_name}`,
          from,
          message1h,
          formatDate(reminder1hBefore),
          formatTime(reminder1hBefore),
          'none',
          'pending',
          timestamp,
        ],
        function (err) {
          if (err) console.error('Erreur création automatisation 1h:', err.message);
          else {
            const automation1h = {
              id: this.lastID,
              campaign_name: `Rappel 1h - RDV ${first_name} ${last_name}`,
              recipients: from,
              message: message1h,
              send_date: formatDate(reminder1hBefore),
              send_time: formatTime(reminder1hBefore),
              recurrence: 'none',
              status: 'pending',
            };
            scheduleAutomation(automation1h);
          }
        }
      );

      res.render('appointment', {
        first_name,
        last_name,
        reason,
        date,
        time,
        from,
      });
    }
  );
});

app.get('/appointments', isAuthenticated, (req, res) => {
  db.all('SELECT * FROM appointments ORDER BY appointment_date ASC, appointment_time ASC', (err, rows) => {
    if (err) return res.status(500).send('Erreur récupération RDV.');
    res.render('appointments', {
      appointments: rows,
      currentPage: 'appointments',
      currentDate: new Date(),
    });
  });
});

app.get('/automations', isAuthenticated, (req, res) => {
  db.all('SELECT * FROM automations ORDER BY created_at DESC', (err, rows) => {
    if (err) return res.status(500).send('Erreur récupération automatisations.');
    res.render('automations', {
      automations: rows,
      currentPage: 'automations',
      currentDate: new Date(),
    });
  });
});

app.get('/automations/new', isAuthenticated, (req, res) => {
  db.all('SELECT DISTINCT from_number FROM conversations', (err, rows) => {
    if (err) return res.status(500).send('Erreur récupération numéros.');
    const existingNumbers = rows.map(row => row.from_number);
    res.render('automation_new', {
      currentPage: 'automations',
      existingNumbers,
      currentDate: new Date(),
    });
  });
});

app.post('/automations', isAuthenticated, (req, res) => {
  const { campaign_name, recipients, message, send_date, send_time, recurrence } = req.body;
  const created_at = new Date().toLocaleString();

  db.run(
    'INSERT INTO automations (campaign_name, recipients, message, send_date, send_time, recurrence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [campaign_name, recipients, message, send_date, send_time, recurrence, created_at],
    function (err) {
      if (err) return res.status(500).send('Erreur enregistrement automatisation.');
      const automation = {
        id: this.lastID,
        campaign_name,
        recipients,
        message,
        send_date,
        send_time,
        recurrence,
        status: 'pending',
      };
      scheduleAutomation(automation);
      res.redirect('/automations');
    }
  );
});

app.post('/automations/delete/:id', isAuthenticated, (req, res) => {
  const automationId = req.params.id;
  db.run('DELETE FROM automations WHERE id = ?', [automationId], function (err) {
    if (err) return res.status(500).send('Erreur suppression automatisation.');
    if (this.changes === 0) return res.status(404).send('Automatisation non trouvée.');
    const job = schedule.scheduledJobs[automationId];
    if (job) job.cancel();
    res.redirect('/automations');
  });
});

app.post('/generate-message', isAuthenticated, async (req, res) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Aucun message fourni.' });

  try {
    const systemMessage = `
Vous êtes un assistant expert en rédaction de messages. Votre tâche est d'améliorer le message fourni pour le rendre clair, engageant et adapté. Conservez l'intention originale, optimisez le ton et la structure. Ajoutez des emojis si pertinent. Réponse concise et prête à l’envoi.
    `;
    const completion = await openai.chat.completions.create({
      model: 'gpt-4.1-nano',
      messages: [
        { role: 'system', content: systemMessage },
        { role: 'user', content: `Améliore ce message : "${prompt}"` },
      ],
      max_tokens: 200,
      temperature: 0.7,
    });

    const message = completion.choices[0].message.content.trim();
    res.json({ message });
  } catch (err) {
    console.error('Erreur génération message:', err);
    res.status(500).json({ error: 'Erreur lors de la génération.' });
  }
});

app.get('/contacts', isAuthenticated, async (req, res) => {
  try {
    db.all('SELECT DISTINCT from_number FROM conversations', async (err, conversationRows) => {
      if (err) {
        console.error('Erreur récupération numéros depuis conversations:', err);
        return res.status(500).send('Erreur serveur.');
      }

      const contacts = [];
      const seenNumbers = new Set();

      for (const row of conversationRows) {
        const number = row.from_number;
        if (!seenNumbers.has(number) && /^\d{8,15}$/.test(number) && !number.startsWith('100')) {
          seenNumbers.add(number);
          const name = `Contact ${number}`;
          contacts.push({ name, number });
        }
      }

      contacts.sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));

      res.render('contacts', {
        contacts,
        currentPage: 'contacts',
        currentDate: new Date(),
      });
    });
  } catch (err) {
    console.error('Erreur récupération contacts:', err);
    res.status(500).send('Erreur serveur.');
  }
});

app.get('/command', (req, res) => {
  const { products, total_price, full_name, phone_number, delivery_address, delivery_date, delivery_time, from } = req.query;

  if (!products || !total_price || !full_name || !phone_number || !delivery_address || !delivery_date || !delivery_time || !from) {
    return res.status(400).send('Informations manquantes pour la commande.');
  }

  const decodedProducts = decodeURIComponent(products);
  const decodedFullName = decodeURIComponent(full_name);
  const decodedPhoneNumber = decodeURIComponent(phone_number);
  const decodedDeliveryAddress = decodeURIComponent(delivery_address);
  const decodedTotalPrice = decodeURIComponent(total_price);
  const decodedDeliveryDate = decodeURIComponent(delivery_date);
  const decodedDeliveryTime = decodeURIComponent(delivery_time);

  const uuid = uuidv4();
  const timestamp = new Date().toLocaleString();

  db.run(
    'INSERT INTO commands (uuid, full_name, phone_number, delivery_address, products, total_price, delivery_date, delivery_time, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      uuid,
      decodedFullName,
      decodedPhoneNumber,
      decodedDeliveryAddress,
      decodedProducts,
      decodedTotalPrice,
      decodedDeliveryDate,
      decodedDeliveryTime,
      'A livrer',
      timestamp,
    ],
    function (err) {
      if (err) {
        console.error('Erreur enregistrement commande:', err.message);
        return res.status(500).send('Erreur lors de l’enregistrement de la commande.');
      }

      res.render('command', {
        uuid,
        products: decodedProducts,
        total_price: decodedTotalPrice,
        full_name: decodedFullName,
        phone_number: decodedPhoneNumber,
        delivery_address: decodedDeliveryAddress,
        delivery_date: decodedDeliveryDate,
        delivery_time: decodedDeliveryTime,
        from,
      });
    }
  );
});

app.get('/commands', isAuthenticated, (req, res) => {
  db.all('SELECT * FROM commands ORDER BY timestamp DESC', (err, rows) => {
    if (err) return res.status(500).send('Erreur récupération commandes.');
    res.render('commands', {
      commands: rows,
      currentPage: 'commands',
      currentDate: new Date(),
    });
  });
});

app.post('/commands/update-status/:id', isAuthenticated, (req, res) => {
  const commandId = req.params.id;
  const { status } = req.body;

  db.get('SELECT * FROM commands WHERE id = ?', [commandId], (err, command) => {
    if (err || !command) return res.status(404).send('Commande non trouvée.');

    db.run('UPDATE commands SET status = ? WHERE id = ?', [status, commandId], (err) => {
      if (err) return res.status(500).send('Erreur mise à jour statut.');
      res.redirect('/commands');
    });
  });
});

app.post('/test-chatbot', isAuthenticated, async (req, res) => {
  const { message, history } = req.body;
  if (!message) return res.status(400).json({ error: 'Aucun message fourni.' });

  try {
    const conversationHistory = history || [];
    conversationHistory.push({ role: 'user', content: message });

    const MAX_HISTORY = 10;
    if (conversationHistory.length > MAX_HISTORY) {
      conversationHistory.splice(0, conversationHistory.length - MAX_HISTORY);
    }

    const systemMessage = `
Vous êtes ${chatbotConfig.name}${chatbotConfig.company ? `, le chatbot officiel de ${chatbotConfig.company}` : ''}. ${
      chatbotConfig.description ? `${chatbotConfig.description}. ` : ''
    }${chatbotConfig.role.replace(/{TRANSACTION_URL}/g, transactionUrl)} ${
      chatbotConfig.use_emojis ? 'Utilise des emojis dans tes réponses.' : 'N’utilise pas d’emojis.'
    } Mon ton est : ${chatbotConfig.tone}. ${
      chatbotConfig.corpus ? `\nCatalogue disponible : ${chatbotConfig.corpus}` : 'Aucun catalogue disponible.'
    }

**Instructions supplémentaires :**
- Fournis des réponses courtes et précises.
- Pose une question à l'utilisateur à la fin de chaque réponse, en lien avec sa demande pour l’orienter.
- Si l'utilisateur mentionne un rendez-vous, collecte les informations progressivement et génère le lien approprié.
- Génère les liens au format spécifié dans le rôle.
`;

    const messages = [
      { role: 'system', content: systemMessage },
      ...conversationHistory,
    ];

    const completion = await openai.chat.completions.create({
      model: 'gpt-4.1-nano',
      messages: messages,
      max_tokens: 500,
      temperature: 0.7,
    });

    const reply = completion.choices[0].message.content.trim();

    res.json({ reply, newMessage: { role: 'assistant', content: reply } });
  } catch (err) {
    console.error('Erreur test chatbot:', err);
    res.status(500).json({ error: 'Erreur lors du test du chatbot.' });
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy();
  res.redirect('/login');
});

// Créer utilisateur admin par défaut
const addUser = (username, password) => {
  bcrypt.hash(password, 10, (err, hash) => {
    if (err) return console.error('Erreur hash mot de passe:', err);
    db.run('INSERT INTO users (username, password) VALUES (?, ?)', [username, hash], (err) => {
      if (err) console.error('Erreur création utilisateur:', err.message);
      else console.log(`Utilisateur ${username} créé.`);
    });
  });
};

addUser('samnk', '1234');

server.listen(port, () => {
  console.log(`Serveur démarré sur http://localhost:${port}`);
});