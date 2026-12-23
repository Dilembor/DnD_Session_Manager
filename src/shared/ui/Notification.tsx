import { useEffect } from "react";
import type { ReactNode } from "react";
import "../../assets/components/Notification.css";

export interface NotificationProps {
	message: ReactNode;
	onClose: () => void;
	duration?: number;
	onClick?: () => void;
}

export default function Notification({
	message,
	onClose,
	duration = 3000,
	onClick,
}: NotificationProps) {
	useEffect(() => {
		const timer = setTimeout(onClose, duration);
		return () => clearTimeout(timer);
	}, [onClose, duration]);

	if (onClick) {
		return (
			<div className="Notification Notification--action" role="status">
				<button type="button" onClick={onClick}>{message}</button>
			</div>
		);
	}
	return <div className="Notification">{message}</div>;
}
