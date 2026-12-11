import { useCallback, useEffect, useRef, useState } from 'react';
import { ethers } from 'ethers';
import contractData from './contractData.json';

const RPC_URL = 'http://127.0.0.1:8545';
const CHAIN_ID = 31337;
const CHAIN_HEX = '0x7a69';

const STATUS = ['—', 'Proposé', 'Actif', 'Suspendu', 'Refusé', 'Révoqué', 'Terminé'];
const STATUS_CLASS = ['muted', 'pending', 'active', 'suspended', 'rejected', 'revoked', 'done'];
const S = { None: 0, Nominated: 1, Active: 2, Suspended: 3, Rejected: 4, Revoked: 5, Completed: 6 };

const readProvider = new ethers.JsonRpcProvider(RPC_URL, ethers.Network.from(CHAIN_ID), {
  staticNetwork: ethers.Network.from(CHAIN_ID),
});
const readContract = new ethers.Contract(contractData.address, contractData.abi, readProvider);

const fmt = (wei) =>
  Number(ethers.formatEther(wei ?? 0n)).toLocaleString('fr-FR', { maximumFractionDigits: 4 }) + ' ETH';
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function errorText(e) {
  return (
    e?.reason ||
    e?.info?.error?.data?.message ||
    e?.info?.error?.message ||
    e?.shortMessage ||
    e?.message ||
    'Erreur inconnue'
  ).replace('execution reverted: ', '').replace("VM Exception while processing transaction: reverted with reason string ", '');
}

const LOG_LABELS = {
  FundsDeposited: (a) => `Dépôt de ${fmt(a.amount)} par ${short(a.from)}`,
  StudentNominated: (a) => `Université : proposition de ${a.fullName} (${a.studentId})`,
  ScholarshipApproved: (a) => `Ministère : bourse approuvée pour ${short(a.student)} — ${fmt(a.monthlyAmount)}/mois × ${a.totalMonths}`,
  NominationRejected: (a) => `Ministère : proposition refusée pour ${short(a.student)}`,
  EnrollmentUpdated: (a) => `Université : ${short(a.student)} ${a.enrolled ? 'réinscrit' : 'non inscrit → bourse suspendue'}${a.reason ? ` (${a.reason})` : ''}`,
  ScholarshipRevoked: (a) => `Ministère : bourse révoquée pour ${short(a.student)}, ${fmt(a.releasedFunds)} libérés`,
  PaymentClaimed: (a) => `Versement de ${fmt(a.amount)} à ${short(a.student)} (${a.months} mois)`,
  ScholarshipCompleted: (a) => `Bourse terminée pour ${short(a.student)}`,
  SurplusWithdrawn: (a) => `Ministère : retrait d'excédent de ${fmt(a.amount)}`,
  UniversityChanged: (a) => `Changement d'université : ${short(a.newUniversity)}`,
};

export default function App() {
  const [account, setAccount] = useState('');
  const [signerContract, setSignerContract] = useState(null);
  const [roles, setRoles] = useState({ ministry: '', university: '' });
  const [stats, setStats] = useState(null);
  const [scholars, setScholars] = useState([]);
  const [mine, setMine] = useState(null);
  const [claimable, setClaimable] = useState({ months: 0n, amount: 0n });
  const [logs, setLogs] = useState([]);
  const [chainTime, setChainTime] = useState({ chain: 0, local: 0 });
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const blockTimes = useRef(new Map());

  const role = same(account, roles.ministry)
    ? 'ministry'
    : same(account, roles.university)
      ? 'university'
      : mine && mine.status !== S.None
        ? 'student'
        : account
          ? 'visitor'
          : '';

  const load = useCallback(async () => {
    try {
      const [st, list, ministry, university, block] = await Promise.all([
        readContract.getStats(),
        readContract.getScholars(),
        readContract.ministry(),
        readContract.university(),
        readProvider.getBlock('latest'),
      ]);
      setStats(st);
      setScholars(list);
      setRoles({ ministry, university });
      setChainTime({ chain: Number(block.timestamp), local: Date.now() });

      if (account) {
        const [me, cl] = await Promise.all([readContract.getScholar(account), readContract.claimable(account)]);
        setMine(me);
        setClaimable({ months: cl.months, amount: cl.amount });
      } else {
        setMine(null);
      }

      const events = await readContract.queryFilter('*', 0, 'latest');
      const recent = events.filter((e) => e.fragment && LOG_LABELS[e.fragment.name]).slice(-40).reverse();
      for (const e of recent) {
        if (!blockTimes.current.has(e.blockNumber)) {
          const b = await readProvider.getBlock(e.blockNumber);
          blockTimes.current.set(e.blockNumber, Number(b.timestamp));
        }
      }
      setLogs(
        recent.map((e) => ({
          key: `${e.transactionHash}-${e.index}`,
          name: e.fragment.name,
          text: LOG_LABELS[e.fragment.name](e.args),
          time: blockTimes.current.get(e.blockNumber),
          tx: e.transactionHash,
        }))
      );
      setOnline(true);
    } catch (e) {
      console.error(e);
      setOnline(false);
    }
  }, [account]);

  useEffect(() => {
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!window.ethereum) return;
    const onAccounts = (accs) => {
      setAccount(accs[0] || '');
      setSignerContract(null);
      if (accs[0]) connect(true);
    };
    window.ethereum.on('accountsChanged', onAccounts);
    return () => window.ethereum.removeListener('accountsChanged', onAccounts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect(silent = false) {
    if (!window.ethereum) {
      setMsg({ type: 'error', text: 'MetaMask est introuvable. Installez l’extension puis rechargez la page.' });
      return;
    }
    try {
      await window.ethereum.request({ method: 'eth_requestAccounts' });
      try {
        await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_HEX }] });
      } catch (err) {
        if (err.code === 4902) {
          await window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [{
              chainId: CHAIN_HEX,
              chainName: 'Hardhat Localhost',
              rpcUrls: [RPC_URL],
              nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            }],
          });
        } else throw err;
      }
      const provider = new ethers.BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      setAccount(await signer.getAddress());
      setSignerContract(new ethers.Contract(contractData.address, contractData.abi, signer));
      if (!silent) setMsg(null);
    } catch (e) {
      setMsg({ type: 'error', text: errorText(e) });
    }
  }

  async function send(label, action) {
    if (!signerContract) return;
    setBusy(true);
    setMsg({ type: 'info', text: `${label} : confirmez la transaction dans MetaMask…` });
    try {
      const tx = await action(signerContract);
      setMsg({ type: 'info', text: `${label} : transaction envoyée, en attente de confirmation…` });
      await tx.wait();
      setMsg({ type: 'success', text: `${label} : confirmé sur la blockchain.` });
      await load();
      return true;
    } catch (e) {
      setMsg({ type: 'error', text: `${label} : ${errorText(e)}` });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const interval = contractData.paymentInterval;
  const ctx = { send, busy, scholars, stats, mine, claimable, chainTime, interval };

  return (
    <div className="app">
      <header>
        <div>
          <h1>BourseChain</h1>
          <p className="subtitle">Distribution transparente des bourses étudiantes sur Ethereum</p>
        </div>
        <div className="wallet">
          {account ? (
            <>
              <span className={`role role-${role}`}>{ROLE_LABEL[role]}</span>
              <code>{short(account)}</code>
            </>
          ) : (
            <button onClick={() => connect()}>Connecter MetaMask</button>
          )}
        </div>
      </header>

      {!online && (
        <div className="msg error">
          Blockchain locale injoignable sur {RPC_URL}. Lancez <code>npm run chain</code> puis <code>npm run deploy:local</code>.
        </div>
      )}
      {msg && (
        <div className={`msg ${msg.type}`} onClick={() => setMsg(null)}>
          {msg.text}
        </div>
      )}

      <Stats stats={stats} interval={interval} />

      {role === 'ministry' && <MinistryPanel {...ctx} />}
      {role === 'university' && <UniversityPanel {...ctx} />}
      {role === 'student' && <StudentPanel {...ctx} />}
      {(role === 'visitor' || role === 'ministry') && <DepositPanel {...ctx} title={role === 'ministry' ? 'Alimenter le fonds' : 'Faire un don au fonds de bourses'} />}
      {!account && (
        <section className="card hint">
          Connectez MetaMask pour agir en tant que ministère, université ou étudiant. Les données ci-dessous sont
          publiques : tout le monde peut vérifier chaque versement.
        </section>
      )}

      <ScholarsTable scholars={scholars} account={account} />
      <Journal logs={logs} />

      <footer>
        Contrat <code>{contractData.address}</code> · Réseau local Hardhat (Chain ID {CHAIN_ID}) · 1 mois de bourse ={' '}
        {interval} s en démonstration
      </footer>
    </div>
  );
}

const ROLE_LABEL = {
  ministry: 'Ministère',
  university: 'Université',
  student: 'Étudiant',
  visitor: 'Donateur / observateur',
  '': '',
};

function Stats({ stats, interval }) {
  if (!stats) return null;
  const items = [
    ['Solde du fonds', fmt(stats.balance)],
    ['Engagé (bourses en cours)', fmt(stats.committed)],
    ['Disponible', fmt(stats.available)],
    ['Total versé aux étudiants', fmt(stats.paid)],
    ['Boursiers actifs', stats.activeScholars.toString()],
  ];
  return (
    <section className="stats">
      {items.map(([label, value]) => (
        <div className="stat" key={label}>
          <span className="stat-label">{label}</span>
          <span className="stat-value">{value}</span>
        </div>
      ))}
    </section>
  );
}

function Badge({ status }) {
  const n = Number(status);
  return <span className={`badge ${STATUS_CLASS[n]}`}>{STATUS[n]}</span>;
}

function MinistryPanel({ send, busy, scholars, stats }) {
  const [form, setForm] = useState({});
  const [withdraw, setWithdraw] = useState('');
  const nominated = scholars.filter((s) => Number(s.status) === S.Nominated);
  const revocable = scholars.filter((s) => [S.Active, S.Suspended].includes(Number(s.status)));
  const val = (addr, key, def) => form[addr]?.[key] ?? def;
  const set = (addr, key, v) => setForm({ ...form, [addr]: { ...form[addr], [key]: v } });

  return (
    <section className="card">
      <h2>Espace Ministère</h2>

      <h3>Propositions de l'université ({nominated.length})</h3>
      {nominated.length === 0 && <p className="muted-text">Aucune proposition en attente.</p>}
      {nominated.map((s) => {
        const monthly = val(s.wallet, 'monthly', '1');
        const months = val(s.wallet, 'months', '10');
        let total = '';
        try { total = fmt(ethers.parseEther(monthly || '0') * BigInt(months || 0)); } catch { /* saisie invalide */ }
        return (
          <div className="row" key={s.wallet}>
            <div className="who">
              <strong>{s.fullName}</strong>
              <span className="muted-text">{s.studentId} · {short(s.wallet)}</span>
            </div>
            <label>ETH / mois<input value={monthly} onChange={(e) => set(s.wallet, 'monthly', e.target.value)} /></label>
            <label>Mois<input value={months} onChange={(e) => set(s.wallet, 'months', e.target.value)} /></label>
            <span className="muted-text">Total engagé : {total}</span>
            <button disabled={busy} onClick={() => send('Approbation', (c) => c.approveScholarship(s.wallet, ethers.parseEther(monthly), BigInt(months)))}>
              Approuver
            </button>
            <button className="danger" disabled={busy} onClick={() => send('Refus', (c) => c.rejectNomination(s.wallet))}>
              Refuser
            </button>
          </div>
        );
      })}

      <h3>Bourses en cours</h3>
      {revocable.length === 0 && <p className="muted-text">Aucune bourse active ou suspendue.</p>}
      {revocable.map((s) => (
        <div className="row" key={s.wallet}>
          <div className="who">
            <strong>{s.fullName}</strong>
            <span className="muted-text">{s.studentId}</span>
          </div>
          <Badge status={s.status} />
          <span>{s.monthsPaid.toString()} / {s.totalMonths.toString()} mois versés</span>
          <button className="danger" disabled={busy} onClick={() => {
            if (confirm(`Révoquer la bourse de ${s.fullName} ? Les mensualités non versées seront annulées.`))
              send('Révocation', (c) => c.revokeScholarship(s.wallet));
          }}>
            Révoquer
          </button>
        </div>
      ))}

      <h3>Retirer l'excédent non engagé</h3>
      <div className="row">
        <span className="muted-text">Disponible : {stats ? fmt(stats.available) : '…'}</span>
        <input placeholder="Montant en ETH" value={withdraw} onChange={(e) => setWithdraw(e.target.value)} />
        <button disabled={busy || !withdraw} onClick={async () => {
          if (await send('Retrait', (c) => c.withdrawSurplus(ethers.parseEther(withdraw)))) setWithdraw('');
        }}>
          Retirer
        </button>
      </div>
    </section>
  );
}

function UniversityPanel({ send, busy, scholars }) {
  const [f, setF] = useState({ wallet: '', name: '', id: '' });
  const enrolled = scholars.filter((s) => [S.Active, S.Suspended].includes(Number(s.status)));

  async function nominate(e) {
    e.preventDefault();
    if (!ethers.isAddress(f.wallet.trim())) return alert('Adresse Ethereum invalide');
    const ok = await send('Proposition', (c) => c.nominateStudent(f.wallet.trim(), f.name.trim(), f.id.trim()));
    if (ok) setF({ wallet: '', name: '', id: '' });
  }

  return (
    <section className="card">
      <h2>Espace Université</h2>

      <h3>Proposer un étudiant boursier</h3>
      <form className="row" onSubmit={nominate}>
        <input placeholder="Nom complet" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input placeholder="Matricule (ex. ETU-2026-010)" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value })} required />
        <input className="wide" placeholder="Adresse du portefeuille 0x…" value={f.wallet} onChange={(e) => setF({ ...f, wallet: e.target.value })} required />
        <button disabled={busy}>Proposer</button>
      </form>

      <h3>Suivi des inscriptions</h3>
      <p className="muted-text">
        Déclarer un étudiant non inscrit suspend immédiatement ses versements, sans intervention du ministère.
      </p>
      {enrolled.length === 0 && <p className="muted-text">Aucun boursier en cours.</p>}
      {enrolled.map((s) => {
        const active = Number(s.status) === S.Active;
        return (
          <div className="row" key={s.wallet}>
            <div className="who">
              <strong>{s.fullName}</strong>
              <span className="muted-text">{s.studentId}</span>
            </div>
            <Badge status={s.status} />
            {active ? (
              <button className="danger" disabled={busy} onClick={() => {
                const reason = prompt('Motif (ex. abandon, non réinscrit) :', 'Non réinscrit');
                if (reason !== null) send('Suspension', (c) => c.setEnrollment(s.wallet, false, reason));
              }}>
                Déclarer non inscrit
              </button>
            ) : (
              <button disabled={busy} onClick={() => send('Réinscription', (c) => c.setEnrollment(s.wallet, true, 'Reinscription confirmee'))}>
                Confirmer la réinscription
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

function StudentPanel({ send, busy, mine, claimable, chainTime, interval }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!mine) return null;

  const status = Number(mine.status);
  const remaining = Number(mine.totalMonths - mine.monthsPaid - claimable.months);
  let countdown = null;
  if (status === S.Active && remaining > 0 && chainTime.chain) {
    // Heure de la chaîne estimée : dernier bloc lu + temps écoulé localement depuis
    const estNow = chainTime.chain + Math.floor((now - chainTime.local) / 1000);
    const elapsed = Math.max(0, estNow - Number(mine.lastAccrual));
    countdown = interval - (elapsed % interval);
  }
  const progress = mine.totalMonths > 0n ? Number((mine.monthsPaid * 100n) / mine.totalMonths) : 0;

  return (
    <section className="card">
      <h2>Ma bourse</h2>
      <div className="row">
        <div className="who">
          <strong>{mine.fullName}</strong>
          <span className="muted-text">Matricule {mine.studentId}</span>
        </div>
        <Badge status={mine.status} />
      </div>

      {status === S.Nominated && <p>Votre dossier a été proposé par l'université. En attente de la décision du ministère.</p>}
      {status === S.Rejected && <p>Votre demande de bourse a été refusée par le ministère.</p>}
      {status === S.Revoked && <p>Votre bourse a été révoquée par le ministère.</p>}
      {status === S.Suspended && (
        <p className="warn">
          Bourse suspendue : l'université n'a pas confirmé votre inscription. Vos mensualités déjà acquises
          ({claimable.months.toString()} mois) seront disponibles après votre réinscription.
        </p>
      )}

      {mine.totalMonths > 0n && (
        <>
          <div className="grid">
            <div><span className="stat-label">Montant mensuel</span><span className="stat-value">{fmt(mine.monthlyAmount)}</span></div>
            <div><span className="stat-label">Mois versés</span><span className="stat-value">{mine.monthsPaid.toString()} / {mine.totalMonths.toString()}</span></div>
            <div><span className="stat-label">Total reçu</span><span className="stat-value">{fmt(mine.totalReceived)}</span></div>
            <div><span className="stat-label">À réclamer</span><span className="stat-value accent">{fmt(claimable.amount)}</span></div>
          </div>
          <div className="progress"><div style={{ width: `${progress}%` }} /></div>
        </>
      )}

      {status === S.Active && (
        <div className="row">
          <button disabled={busy || claimable.months === 0n} onClick={() => send('Réclamation', (c) => c.claim())}>
            Recevoir {claimable.months.toString()} mensualité(s)
          </button>
          {countdown !== null && <span className="muted-text">Prochaine mensualité acquise dans ~{countdown} s</span>}
        </div>
      )}
      {status === S.Completed && <p>Bourse entièrement versée. Félicitations !</p>}
    </section>
  );
}

function DepositPanel({ send, busy, title }) {
  const [amount, setAmount] = useState('');
  return (
    <section className="card">
      <h2>{title}</h2>
      <div className="row">
        <input placeholder="Montant en ETH" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button disabled={busy || !amount} onClick={async () => {
          if (await send('Dépôt', (c) => c.deposit({ value: ethers.parseEther(amount) }))) setAmount('');
        }}>
          Déposer
        </button>
      </div>
    </section>
  );
}

function ScholarsTable({ scholars, account }) {
  return (
    <section className="card">
      <h2>Registre public des boursiers</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Étudiant</th>
              <th>Matricule</th>
              <th>Portefeuille</th>
              <th>Statut</th>
              <th>Mensualité</th>
              <th>Mois versés</th>
              <th>Total reçu</th>
            </tr>
          </thead>
          <tbody>
            {scholars.length === 0 && (
              <tr><td colSpan="7" className="muted-text">Aucun étudiant enregistré.</td></tr>
            )}
            {scholars.map((s) => (
              <tr key={s.wallet} className={same(s.wallet, account) ? 'me' : ''}>
                <td>{s.fullName}</td>
                <td>{s.studentId}</td>
                <td><code>{short(s.wallet)}</code></td>
                <td><Badge status={s.status} /></td>
                <td>{s.monthlyAmount > 0n ? fmt(s.monthlyAmount) : '—'}</td>
                <td>{s.totalMonths > 0n ? `${s.monthsPaid} / ${s.totalMonths}` : '—'}</td>
                <td>{fmt(s.totalReceived)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Journal({ logs }) {
  return (
    <section className="card">
      <h2>Journal d'audit (événements on-chain)</h2>
      {logs.length === 0 && <p className="muted-text">Aucun événement.</p>}
      <ul className="journal">
        {logs.map((l) => (
          <li key={l.key} className={`log-${l.name}`}>
            <span className="time">{l.time ? new Date(l.time * 1000).toLocaleString('fr-FR') : ''}</span>
            <span>{l.text}</span>
            <code title={l.tx}>{short(l.tx)}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}
