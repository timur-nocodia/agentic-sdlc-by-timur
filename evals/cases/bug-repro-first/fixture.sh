shop_base
replace_in_file src/shipping.js "subtotal >= FREE_FROM" "subtotal > FREE_FROM"
git commit -qam "Порог бесплатной доставки"
