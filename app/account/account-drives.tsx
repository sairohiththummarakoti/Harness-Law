import { FolderOpen } from "lucide-react";
import styles from "./account.module.css";

export default function AccountDrives({ userId, onNavigate }: { userId: string; onNavigate: (page: string) => void }) {
  if (!userId) return null;
  return <section className={styles.card}>
    <h2 className={styles.cardTitle}><FolderOpen size={20} aria-hidden="true" />Evidence & connected locations</h2>
    <p className={styles.cardDesc}>Manage cloud connections, uploaded files, and evidence folders together in your Evidence library.</p>
    <button type="button" onClick={() => onNavigate("evidence")} className={styles.navLink}>Open Evidence library</button>
  </section>;
}
