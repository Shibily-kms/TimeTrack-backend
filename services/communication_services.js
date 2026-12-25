const { default: axios } = require("axios")


const sendWhatsappMessage = async ({ senderPhoneNumberId, to, type, content }) => {

    try {
        const result = await axios.post(process.env.CN_WABA_URL,
            {
                phone_number_id: senderPhoneNumberId,
                to,
                type,
                content
            },
            {
                headers: {
                    'x-service-api-key': process.env.CN_SECRET_API_KEY,
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                }
            }
        )

        return result

    } catch (error) {
        console.error(
            '[sendWhatsappMessage] failed:',
            error?.response?.status ?? error?.code,
            error?.response?.data || error?.message || error?.errors?.[0]?.message || error
        )
        return null
    }
}

const sendWhatsappBroadcastMessage = async ({ senderPhoneNumberId, broadcastNumbers = [], type, content }) => {

    try {

        const results = await Promise.allSettled(
            broadcastNumbers.map((to) =>
                axios.post(
                    process.env.CN_WABA_URL,
                    {
                        phone_number_id: senderPhoneNumberId,
                        to,
                        type,
                        content,
                    },
                    {
                        headers: {
                            "x-service-api-key": process.env.CN_SECRET_API_KEY,
                            "Content-Type": "application/json",
                            Accept: "application/json",
                        },
                    }
                )
            )
        );

        return result

    } catch (error) {
        console.error(
            '[sendWhatsappBroadcastMessage] failed:',
            error?.response?.status,
            error?.response?.data || error?.message
        )
        return null
    }
}

module.exports = { sendWhatsappMessage, sendWhatsappBroadcastMessage }